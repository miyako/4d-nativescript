# Offline cache, outbox and sync

The offline package is database-first and transport-agnostic. It only needs a `SqliteDriver`; no platform import is made by the main entry point.

```ts
import { createOffline } from "@miyako/4d-offline";
import { NodeSqliteDriver } from "@miyako/4d-offline/node";

const offline = createOffline({
  driver: new NodeSqliteDriver("/app/data.sqlite"),
  serverId: "erp",
  userId: "ada",
  cache: { list: "staleWhileRevalidate", detail: "networkFirst" },
});
await offline.initialize();
```

The constructor also accepts a `clock` for tests. `initialize()` migrates the schema and marks records left `inFlight` by a previous process as failed with an unknown outcome.

## Partitions and seed data

Every entity, selection, outbox row and sync cursor is scoped by `(serverId, userId)`. Switching accounts creates a different partition; call `clearPartition()` only for the current one. `importSeed(seed)` writes a catalog-hash marker and never overwrites dirty local rows. Import it again after changing the catalog hash only when appropriate.

## Cache policies

`OfflineCache` offers `networkFirst`, `cacheFirst`, `cacheOnly`, and `staleWhileRevalidate`. Defaults are configurable (`list` defaults to SWR, `detail` to networkFirst). It can hydrate cached wires into the normal core entity object via the injected `DataClass.hydrate`.

- Cache keys include the data-class name and canonicalized query options.
- A miss in `cacheOnly` throws `FourDOfflineError` with kind `offline`.
- A network failure falls back to a cached selection/detail when available and reports `stale: true`.
- `staleWhileRevalidate` returns cached data immediately with a `revalidating` promise. Errors there are available in the resolved outcome.
- Revalidation is single-flight per key.

## Outbox

`enqueueCreate`, `enqueueUpdate`, `enqueueDelete` and `enqueueFunction` write a local optimistic entity and a durable outbox row in one SQLite transaction. `replay({ dataClasses })` processes rows in sequence:

1. re-read the row (a prior create may have remapped its local key);
2. mark it in-flight and increment attempts;
3. perform the write;
4. mark completed, conflict, or failed; the first failure stops replay.

A create reply with a server key remaps the cached entity and all later outbox rows. Pending local edits are reapplied to the remapped cache row. The server's returned stamp replaces the local stamp.

The package deliberately does **not** auto-retry timeouts or transport failures whose write outcome is unknown. Those rows become `failed` with `unknownOutcome: true` in `lastError`. Inspect the server state first, then `requeueOutbox(seq)` explicitly. This avoids duplicate creates.

## Conflicts

A stale-stamp write stores a `_4d_conflict` row with local, base and server data and marks the outbox row `conflict`. Replay stops. Resolve explicitly:

```ts
const conflicts = await offline.outbox.conflicts();
await offline.outbox.resolveConflict(conflicts[0].id, "clientWins", { dataClasses: { Customer } });
```

`clientWins` and `merge` fetch the latest server entity and write with its current stamp. `serverWins` adopts the server/current cache value. A `merge` callback receives local/current data and returns the next write. Conflicts remain inspectable if resolution fails.

## Sync scopes

`OfflineSync.pullScope()` calls a caller-supplied `fetch({ cursor, full, signal })` and applies a batch of upserts/tombstones. Level 1 uses the caller's cursor fields, such as `__GlobalStamp` or a timestamp contract, and may run a full reconciliation. Level 2 sync uses explicit batches/deletions. The cursor and all entity/tombstone changes commit in one SQLite transaction.

- Dirty cache rows are not overwritten by a pull; a differing stamp creates a conflict.
- Full reconciliation deletes clean rows that are missing from the snapshot. A record dropping out of a filtered scope is an application concern; do not equate filter membership changes with deletion.
- The package does not invent `__GlobalStamp` or `__DeletedRecords`. The server/component must supply them and the caller must map them into a `SyncBatch`.

See the tests in `packages/4d-offline/test/` for executable examples.

## Limitations

The driver contract must provide real transactions. Network outage detection and retry timing belong to the application. The outbox records operation intents, not full request replay sessions; login must be restored before replay. Multi-user writes and server-side business functions with external side effects can still duplicate if the server does not honor idempotency keys.
