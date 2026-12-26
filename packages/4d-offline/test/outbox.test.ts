import { afterEach, describe, expect, it } from "vitest";
import { FourDError } from "@miyako/4d-core";
import { NodeSqliteDriver } from "../src/drivers/node-sqlite.js";
import { OfflineDatabase } from "../src/database/offline-database.js";
import { OfflineOutbox } from "../src/outbox/outbox.js";
import { FakeServer } from "./helpers/fake-data-class.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function setup(initial: Record<string, unknown>[] = []) {
  const driver = new NodeSqliteDriver();
  const database = new OfflineDatabase({ driver, serverId: "erp", userId: "ada" });
  await database.initialize();
  cleanups.push(() => driver.close());
  return { driver, database, server: new FakeServer("Customer", initial) };
}

describe("offline outbox", () => {
  it("persists optimistic create/update in order and remaps a local key after replay", async () => {
    const { database, server } = await setup();
    const outbox = new OfflineOutbox(database);
    const dataClasses = { Customer: server.dataClass };
    const created = await outbox.enqueueCreate(dataClasses.Customer, { name: "Ada" });
    expect(created.localKey.startsWith("local:")).toBe(true);
    expect((await database.getEntity("Customer", created.localKey))?.dirty).toBe(true);
    const update = await outbox.enqueueUpdate(dataClasses.Customer, created.localKey, { name: "Grace" });
    expect(update.seq).toBe(created.record.seq + 1);
    expect((await outbox.list({ states: ["pending"] })).length).toBe(2);

    const result = await outbox.replay({ dataClasses });
    expect(result.completed).toBe(2);
    expect(result.failed).toBe(0);
    expect(result.remainingPending).toBe(0);
    expect(server.rows.size).toBe(1);
    const [row] = [...server.rows.values()];
    expect(row?.name).toBe("Grace");
    expect(row?.__KEY).toBe("server-1");
    const cached = await database.getEntity("Customer", "server-1");
    expect(cached?.wire.name).toBe("Grace");
    expect(cached?.dirty).toBe(false);
    expect(await database.getEntity("Customer", created.localKey)).toBeNull();
    const records = await outbox.list();
    expect(records.every((record) => record.state === "completed")).toBe(true);
    expect(records[1]?.entityKey).toBe("server-1");
  });

  it("marks unknown write outcomes failed and never replays them automatically", async () => {
    const { database, server } = await setup([{ __KEY: "1", __STAMP: 5, name: "base" }]);
    const outbox = new OfflineOutbox(database);
    const dataClasses = { Customer: server.dataClass };
    await database.putEntity("Customer", { __KEY: "1", __STAMP: 5, name: "base" });
    const record = await outbox.enqueueUpdate(dataClasses.Customer, "1", { name: "local" });
    server.setWriteUnknown();
    const result = await outbox.replay({ dataClasses });
    expect(result.failed).toBe(1);
    const failed = (await outbox.list())[0]!;
    expect(failed.state).toBe("failed");
    expect(JSON.parse(failed.lastError!).unknownOutcome).toBe(true);
    expect(server.calls.filter((call) => call.kind === "update")).toHaveLength(1);

    server.writeError = undefined;
    await database.requeueOutbox(record.seq);
    const second = await outbox.replay({ dataClasses });
    expect(second.completed).toBe(1);
    expect((await outbox.list())[0]?.state).toBe("completed");
  });

  it("surfaces a conflict and resolves clientWins against the latest server stamp", async () => {
    const { database, server } = await setup([{ __KEY: "1", __STAMP: 5, name: "base" }]);
    const outbox = new OfflineOutbox(database);
    const dataClasses = { Customer: server.dataClass };
    await database.putEntity("Customer", { __KEY: "1", __STAMP: 5, name: "base" });
    await outbox.enqueueUpdate(dataClasses.Customer, "1", { name: "local" });
    server.rows.set("1", { __KEY: "1", __STAMP: 6, name: "remote" });
    const result = await outbox.replay({ dataClasses });
    expect(result.conflicts).toBe(1);
    const [conflict] = await outbox.conflicts();
    expect(conflict).toMatchObject({ entityKey: "1", dataClass: "Customer", baseStamp: 5, serverStamp: 6 });
    expect((conflict?.local as Record<string, unknown>).name).toBe("local");
    expect((conflict?.server as Record<string, unknown>).name).toBe("remote");

    await outbox.resolveConflict(conflict!.id, "clientWins", { dataClasses });
    const current = server.rows.get("1")!;
    expect(current.name).toBe("local");
    expect(current.__STAMP).toBe(7);
    expect((await database.getEntity("Customer", "1"))?.wire.name).toBe("local");
    expect(await database.listConflicts("Customer")).toHaveLength(0);
    expect((await outbox.list())[0]?.state).toBe("completed");
  });

  it("rejects malformed update targets and recovers an in-flight record as unknown", async () => {
    const { driver, database, server } = await setup([{ __KEY: "1", __STAMP: 5, name: "base" }]);
    const outbox = new OfflineOutbox(database);
    const dataClasses = { Customer: server.dataClass };
    await expect(outbox.enqueueUpdate(dataClasses.Customer, "missing", { name: "x" })).rejects.toBeInstanceOf(FourDError);
    await database.putEntity("Customer", { __KEY: "1", __STAMP: 5, name: "base" });
    const record = await outbox.enqueueUpdate(dataClasses.Customer, "1", { name: "local" });
    await database.updateOutbox(record.seq, { state: "inFlight" });
    const restarted = new OfflineDatabase({ driver, serverId: "erp", userId: "ada" });
    await restarted.initialize();
    const recovered = (await restarted.listOutbox())[0]!;
    expect(recovered.state).toBe("failed");
    expect(JSON.parse(recovered.lastError!).kind).toBe("unknownOutcome");
  });
});
