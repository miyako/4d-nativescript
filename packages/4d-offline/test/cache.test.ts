import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FourDError, FourDNetworkError, isFourDError } from "@miyako/4d-core";
import { NodeSqliteDriver } from "../src/drivers/node-sqlite.js";
import { OfflineCache } from "../src/cache/cache.js";
import { OfflineSync } from "../src/sync/sync.js";
import { OfflineDatabase, type SelectionSnapshot } from "../src/database/offline-database.js";
import { FakeServer } from "./helpers/fake-data-class.js";
import { FourDSelection } from "@miyako/4d-core";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe("offline SQLite schema", () => {
  it("survives a database reopen and keeps partitions isolated", async () => {
    const directory = await mkdtemp(join(tmpdir(), "4d-offline-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const file = join(directory, "offline.sqlite");
    const first = new NodeSqliteDriver(file);
    const database = new OfflineDatabase({ driver: first, serverId: "erp", userId: "ada" });
    await database.initialize();
    await database.putEntity("Customer", { __KEY: "1", __STAMP: 3, name: "Ada" });
    await database.saveCatalog("hash-1", '{"dataclasses":[]}');
    await database.close();

    const reopened = new NodeSqliteDriver(file);
    cleanups.push(() => reopened.close());
    const again = new OfflineDatabase({ driver: reopened, serverId: "erp", userId: "ada" });
    await again.initialize();
    expect((await again.getEntity("Customer", "1"))?.wire.name).toBe("Ada");
    expect((await again.loadCatalog())?.hash).toBe("hash-1");

    const other = new OfflineDatabase({ driver: reopened, serverId: "erp", userId: "grace" });
    await other.initialize();
    expect(await other.getEntity("Customer", "1")).toBeNull();
    await other.putEntity("Customer", { __KEY: "1", __STAMP: 1, name: "Grace" });
    expect((await other.getEntity("Customer", "1"))?.wire.name).toBe("Grace");
    expect((await again.getEntity("Customer", "1"))?.wire.name).toBe("Ada");
    await other.clearPartition();
    expect(await other.getEntity("Customer", "1")).toBeNull();
    expect((await again.getEntity("Customer", "1"))?.wire.name).toBe("Ada");
  });

  it("imports a seed snapshot once per catalog hash without overwriting dirty rows", async () => {
    const driver = new NodeSqliteDriver();
    const database = new OfflineDatabase({ driver, serverId: "erp", userId: "ada" });
    cleanups.push(() => driver.close());
    await database.initialize();
    await database.putEntity("Customer", { __KEY: "1", __STAMP: 2, name: "local" }, { dirty: true, force: true });
    const seed = {
      version: 1 as const,
      catalogHash: "abc",
      scopes: [
        {
          name: "customers",
          dataClass: "Customer",
          items: [
            { __KEY: "1", __STAMP: 1, name: "seed" },
            { __KEY: "2", __STAMP: 1, name: "seed-two" },
          ],
        },
      ],
    };
    const imported = await database.importSeed(seed);
    expect(imported).toEqual({ imported: true, entities: 1, scopes: 1 });
    expect((await database.getEntity("Customer", "1"))?.wire.name).toBe("local");
    expect((await database.getEntity("Customer", "2"))?.wire.name).toBe("seed-two");
    expect((await database.importSeed(seed)).imported).toBe(false);
  });
});

describe("offline cache policies", () => {
  it("implements cacheOnly, networkFirst fallback and staleWhileRevalidate", async () => {
    const driver = new NodeSqliteDriver();
    const database = new OfflineDatabase({ driver, serverId: "erp", userId: "ada" });
    cleanups.push(() => driver.close());
    await database.initialize();
    const cache = new OfflineCache(database);
    const server = new FakeServer("Customer", [{ __KEY: "1", __STAMP: 1, name: "Ada" }]);
    const dataClass = server.dataClass;

    await expect(cache.list(dataClass, {}, { policy: "cacheOnly" })).rejects.toSatisfy(
      (error: unknown) => isFourDError(error) && error.kind === "offline",
    );
    const network = await cache.list(dataClass, {}, { policy: "networkFirst" });
    expect(network.source).toBe("network");
    expect(network.count).toBe(1);
    expect(server.listCount).toBe(1);
    const cached = await cache.list(dataClass, {}, { policy: "cacheOnly" });
    expect(cached.source).toBe("cache");
    expect((cached.entities[0] as unknown as { name: string }).name).toBe("Ada");

    server.listError = new FourDNetworkError("offline");
    const fallback = await cache.list(dataClass, {}, { policy: "networkFirst" });
    expect(fallback.source).toBe("cache");
    expect(fallback.stale).toBe(true);

    server.listError = undefined;
    const revalidated = await cache.list(dataClass, {}, { policy: "staleWhileRevalidate" });
    expect(revalidated.source).toBe("cache");
    expect(revalidated.revalidating).toBeDefined();
    const outcome = await revalidated.revalidating!;
    expect(outcome.ok).toBe(true);
    expect(server.listCount).toBe(3);
  });

  it("serves detail entities from cache and avoids duplicate in-flight reads", async () => {
    const driver = new NodeSqliteDriver();
    const database = new OfflineDatabase({ driver, serverId: "erp", userId: "ada" });
    cleanups.push(() => driver.close());
    await database.initialize();
    const cache = new OfflineCache(database);
    const server = new FakeServer("Customer", [{ __KEY: "1", __STAMP: 1, name: "Ada" }]);
    const dataClass = server.dataClass;
    const [first, second] = await Promise.all([
      cache.get(dataClass, "1", { policy: "networkFirst" }),
      cache.get(dataClass, "1", { policy: "networkFirst" }),
    ]);
    expect(first.entity.key).toBe("1");
    expect(second.entity.key).toBe("1");
    expect(server.getCount).toBe(1);
    const cached = await cache.get(dataClass, "1", { policy: "cacheOnly" });
    expect(cached.source).toBe("cache");
    await expect(cache.get(dataClass, "missing", { policy: "cacheOnly" })).rejects.toBeInstanceOf(FourDError);
  });
});

describe("offline sync", () => {
  it("commits upserts, tombstones and cursor together and surfaces pull conflicts", async () => {
    const driver = new NodeSqliteDriver();
    const database = new OfflineDatabase({ driver, serverId: "erp", userId: "ada" });
    cleanups.push(() => driver.close());
    await database.initialize();
    const sync = new OfflineSync(database);
    await database.putEntity("Customer", { __KEY: "1", __STAMP: 1, name: "base" });
    await database.putEntity("Customer", { __KEY: "2", __STAMP: 1, name: "old" });
    await database.putEntity("Customer", { __KEY: "3", __STAMP: 1, name: "local" }, { dirty: true, force: true });
    const result = await sync.applyBatch({
      id: "customers",
      pull: async () => ({
        dataClass: "Customer",
        upserts: [
          { __KEY: "1", __STAMP: 2, name: "server" },
          { __KEY: "3", __STAMP: 2, name: "remote" },
        ],
        deletedKeys: ["2"],
        nextCursor: "cursor-2",
        full: true,
      }),
    });
    expect(result).toMatchObject({ upserted: 1, deleted: 2, conflicts: 1, cursor: "cursor-2" });
    expect((await database.getSyncState("customers"))?.cursor).toBe("cursor-2");
    expect((await database.getEntity("Customer", "1"))?.wire.name).toBe("server");
    expect(await database.getEntity("Customer", "2")).toBeNull();
    expect((await database.getEntity("Customer", "3"))?.wire.name).toBe("local");
    expect((await database.listConflicts("Customer")).length).toBe(1);
  });

  it("advances a scope cursor only after its snapshot commits", async () => {
    const driver = new NodeSqliteDriver();
    const database = new OfflineDatabase({ driver, serverId: "erp", userId: "ada" });
    cleanups.push(() => driver.close());
    await database.initialize();
    const sync = new OfflineSync(database);
    const selection = new FourDSelection<object>({
      entities: [],
      count: 0,
      sent: 0,
      first: 0,
      raw: {},
    });
    selection;
    await expect(
      sync.pullScope({
        id: "customers",
        dataClass: "Customer",
        fetch: async () => {
          throw new Error("server offline");
        },
      }),
    ).rejects.toBeInstanceOf(FourDError);
    expect(await database.getSyncState("customers")).toBeNull();
  });
});
