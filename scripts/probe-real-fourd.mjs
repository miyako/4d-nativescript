// Live acceptance probe for the disposable 4D project in reference_server.
// Start that project as a 4D Server (verified on 21.2 build 21.100711) with
// its REST server on localhost port 28080, then run:
//
//   pnpm probe:live
//
// Environment overrides: FOURD_URL, FOURD_ADMIN_USERNAME, FOURD_ADMIN_PASSWORD,
// FOURD_STAFF_USERNAME, FOURD_STAFF_PASSWORD.
import assert from "node:assert/strict";
import { createClient } from "../packages/4d-core/dist/index.js";
import { NodeFetchTransport } from "../packages/4d-codegen/dist/node-transport.js";
import { createOffline } from "../packages/4d-offline/dist/index.js";
import { NodeSqliteDriver } from "../packages/4d-offline/dist/drivers/node-sqlite.js";

const baseUrl = process.env.FOURD_URL ?? "http://127.0.0.1:28080";
const adminUsername = process.env.FOURD_ADMIN_USERNAME ?? "admin";
const adminPassword = process.env.FOURD_ADMIN_PASSWORD ?? "4d-test-admin-2026";
const staffUsername = process.env.FOURD_STAFF_USERNAME ?? "staff";
const staffPassword = process.env.FOURD_STAFF_PASSWORD ?? "4d-test-staff-2026";

class RecordingTransport {
  constructor() {
    this.inner = new NodeFetchTransport();
    this.requests = [];
  }
  async send(request) {
    const response = await this.inner.send(request);
    this.requests.push({ method: request.method, url: request.url, status: response.status });
    return response;
  }
}

function makeClient(transport) {
  return createClient({
    baseUrl,
    allowInsecureHttp: true,
    transport,
    auth: { mode: "forceLogin", functionName: "authentify" },
    functionAllowlist: ["authentify", "mobileCapabilities", "mobileSearch", "touch"],
    timeoutMs: 10000,
  });
}

const transport = new RecordingTransport();
const client = makeClient(transport);
const runId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
let adminLoggedIn = false;
let employeeKey;
let offlineKey;
let deleted = false;
let offline;
const summary = {};

try {
  await client.initialize();
  summary.initialAuthState = client.auth.state;

  await client.auth.login({ name: adminUsername, password: adminPassword });
  adminLoggedIn = true;
  summary.login = {
    state: client.auth.state,
    userId: client.auth.userId,
    username: client.auth.username,
    privileges: client.auth.privileges,
  };

  const catalog = await client.catalog.load();
  summary.catalog = {
    names: catalog.dataClasses.map((item) => item.name),
    version: catalog.version ?? null,
  };
  assert(catalog.dataClasses.some((item) => item.name === "Employees"));
  assert(catalog.dataClasses.some((item) => item.name === "Users"));

  const employees = client.dataClass("Employees");
  const page = await employees.list({ filter: "active = true", top: 2, orderBy: "name" });
  assert.equal(page.entities.length, 2);
  assert.equal(page.entities[0]?.name, "Ada Lovelace");
  summary.query = { count: page.count, names: page.entities.map((entity) => entity.name) };

  const created = await employees.create({
    name: `SDK probe ${runId}`,
    email: `probe-${runId}@example.test`,
    active: true,
    departmentID: "dept-sales",
  });
  employeeKey = created.key;
  assert.equal(created.name, `SDK probe ${runId}`);
  summary.create = { key: created.key, stamp: created.stamp };

  const staleStamp = created.stamp ?? 0;
  const loaded = await employees.get(employeeKey);
  assert.equal(loaded.name, `SDK probe ${runId}`);
  loaded.name = `SDK probe updated ${runId}`;
  const updated = await loaded.save();
  assert.equal(updated.name, `SDK probe updated ${runId}`);
  assert.notEqual(updated.stamp, staleStamp);
  summary.update = { key: updated.key, stamp: updated.stamp };

  await assert.rejects(
    () => employees.update({ __KEY: employeeKey, __STAMP: staleStamp }, { name: "stale write" }),
    (error) => {
      summary.conflict = { kind: error.kind, status: error.status, serverCode: error.serverCode };
      return error.kind === "conflict";
    },
  );

  const capabilities = await client.call("mobileCapabilities");
  assert.equal(capabilities.apiVersion, "1.0.0");
  summary.datastoreFunction = capabilities;

  const searched = await employees.call("mobileSearch", "active = true", 2);
  assert.equal(searched.__COUNT, 3);
  summary.dataclassFunction = { count: searched.__COUNT, names: searched.__ENTITIES?.map((entity) => entity.name) };

  const touched = await employees.callOn(page.entities[0].__KEY, "touch");
  assert.equal(touched.name, "Ada Lovelace");
  summary.entityFunction = { name: touched.name, stamp: touched.__STAMP };

  const entitySet = await employees.openEntitySet({ filter: "active = true", top: 2 });
  summary.entitySet = { id: entitySet.id };
  const entitySetPage = await entitySet.page({ top: 2 });
  assert.equal(entitySetPage.entities.length, 2);
  const releaseRequestsBefore = transport.requests.length;
  await entitySet.release();
  const releaseRequests = transport.requests.slice(releaseRequestsBefore);
  assert.equal(releaseRequests.length, 1);
  assert.equal(releaseRequests[0].method, "POST");
  assert.equal(new URL(releaseRequests[0].url).pathname, "/rest/$entityset/$release");
  assert.equal(releaseRequests[0].status, 200);
  summary.entitySetRelease = {
    method: releaseRequests[0].method,
    path: new URL(releaseRequests[0].url).pathname,
    status: releaseRequests[0].status,
  };

  const upload = await client.upload(new Uint8Array(png), { kind: "image", mimeType: "image/png" });
  assert(upload.id.length > 0);
  const withPhoto = await employees.update(updated, { photo: upload.reference });
  const photo = withPhoto.photo;
  assert(photo && photo.__deferred && photo.__deferred.image === true);
  const downloadUri = client.uploads.imageUri(photo);
  const downloaded = await client.download(downloadUri);
  const downloadedBuffer = Buffer.from(downloaded);
  assert.equal(downloadedBuffer.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  summary.upload = {
    id: upload.id,
    bytes: downloaded.length,
    width: downloadedBuffer.readUInt32BE(16),
    height: downloadedBuffer.readUInt32BE(20),
  };

  offline = createOffline({
    driver: new NodeSqliteDriver(),
    serverId: "reference-server",
    userId: "admin",
  });
  await offline.initialize();
  await offline.outbox.enqueueCreate(employees, {
    name: `Offline probe ${runId}`,
    email: `offline-${runId}@example.test`,
    active: true,
    departmentID: "dept-sales",
  });
  const replay = await offline.outbox.replay({ dataClasses: { Employees: employees } });
  assert.equal(replay.completed, 1);
  assert.equal(replay.failed, 0);
  const offlineRecords = await offline.outbox.list();
  offlineKey = offlineRecords[0]?.entityKey;
  assert(offlineKey);
  const offlineEntity = await employees.get(offlineKey);
  assert.equal(offlineEntity.name, `Offline probe ${runId}`);
  summary.offlineOutbox = {
    completed: replay.completed,
    localKeyRemapped: !String(offlineRecords[0]?.entityKey).startsWith("local:"),
    serverKey: offlineKey,
  };
  await offline.close();
  offline = undefined;

  await employees.delete(employeeKey);
  deleted = true;
  await assert.rejects(
    () => employees.get(employeeKey),
    (error) => {
      summary.notFound = { kind: error.kind, status: error.status, serverCode: error.serverCode };
      return error.kind === "not-found";
    },
  );

  await client.auth.logout();
  assert.equal(client.auth.state, "anonymous");
  await client.auth.login({ name: staffUsername, password: staffPassword });
  summary.staffLogin = { state: client.auth.state, privileges: client.auth.privileges };
  const staffPage = await employees.list({ top: 1 });
  assert.equal(staffPage.entities.length, 1);
  await assert.rejects(
    () =>
      employees.create({
        name: `Denied ${runId}`,
        email: `denied-${runId}@example.test`,
        active: true,
        departmentID: "dept-sales",
      }),
    (error) => {
      summary.staffWrite = { kind: error.kind, status: error.status, serverCode: error.serverCode };
      return error.kind === "forbidden";
    },
  );

  assert.equal(transport.requests.some((request) => request.url.includes("$method=release")), false);
  console.log(JSON.stringify(summary, null, 2));
  console.log("LIVE_4D_PROBE_OK");
} catch (error) {
  console.error("LIVE_4D_PROBE_FAILED");
  console.error(error);
  process.exitCode = 1;
} finally {
  if (offline) {
    try {
      await offline.close();
    } catch {
      // Ignore cleanup errors from the disposable local database.
    }
  }
  if ((employeeKey && !deleted) || offlineKey) {
    try {
      if (!adminLoggedIn) throw new Error("admin session was not established");
      if (client.auth.username !== adminUsername) {
        await client.auth.logout();
        await client.auth.login({ name: adminUsername, password: adminPassword });
      }
      if (employeeKey && !deleted) {
        await client.dataClass("Employees").delete(employeeKey);
        console.error(`cleanup deleted Employees[${employeeKey}]`);
      }
      if (offlineKey) {
        await client.dataClass("Employees").delete(offlineKey);
        console.error(`cleanup deleted Employees[${offlineKey}]`);
      }
    } catch (cleanupError) {
      console.error("cleanup failed", cleanupError);
    }
  }
  await client.dispose();
}
