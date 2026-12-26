import type { FourDConflict, FourDKey } from "@miyako/4d-core";
import { FourDError } from "@miyako/4d-core";
import type { SqliteDriver, SqlValue } from "./driver.js";
import { migrate } from "./migrations.js";

export type OutboxOperation = "create" | "update" | "delete" | "call";
export type OutboxState = "pending" | "inFlight" | "conflict" | "failed" | "completed";

export interface OfflinePartition {
  serverId: string;
  userId: string;
}

export interface OfflineDatabaseOptions {
  driver: SqliteDriver;
  serverId: string;
  userId: string;
  clock?: () => number;
}

export interface CachedCatalog {
  hash: string;
  json: string;
  fetchedAt: number;
}

export interface CachedEntity {
  dataClass: string;
  key: string;
  stamp?: number;
  timestamp?: string;
  wire: Record<string, unknown>;
  dirty: boolean;
  deleted: boolean;
  updatedAt: number;
}

export interface SelectionSnapshot {
  keys: string[];
  count: number;
  sent: number;
  first: number;
  entityModel?: string;
  globalStamp?: number;
  fetchedAt?: number;
}

export interface CachedBlob {
  dataClass: string;
  entityKey: string;
  attribute: string;
  filePath: string;
  etag?: string;
  fetchedAt: number;
}

export interface OutboxRecord {
  seq: number;
  operation: OutboxOperation;
  dataClass: string;
  entityKey?: string;
  payload: Record<string, unknown>;
  baseStamp?: number;
  idempotencyKey?: string;
  state: OutboxState;
  attempts: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

export interface OutboxInsert {
  operation: OutboxOperation;
  dataClass: string;
  entityKey?: string;
  payload: Record<string, unknown>;
  baseStamp?: number;
  idempotencyKey?: string;
  state?: OutboxState;
}

export interface FourDSeedSnapshot {
  version: 1;
  catalogHash: string;
  catalogVersion?: string;
  scopes: {
    name: string;
    dataClass: string;
    items: readonly Record<string, unknown>[];
  }[];
}

export interface SeedImportResult {
  imported: boolean;
  entities: number;
  scopes: number;
}

export interface StoredConflict extends FourDConflict<unknown> {
  id: number;
  dataClass: string;
  outboxSeq?: number;
  createdAt: number;
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function mapEntityRow(row: Record<string, unknown>): CachedEntity {
  return {
    dataClass: String(row.dataclass),
    key: String(row.entity_key),
    ...(numberOrUndefined(row.stamp) !== undefined ? { stamp: Number(row.stamp) } : {}),
    ...(typeof row.timestamp === "string" ? { timestamp: row.timestamp } : {}),
    wire: parseJson<Record<string, unknown>>(row.json, {}),
    dirty: Number(row.dirty) === 1,
    deleted: Number(row.deleted) === 1,
    updatedAt: Number(row.updated_at),
  };
}

function mapOutboxRow(row: Record<string, unknown>): OutboxRecord {
  return {
    seq: Number(row.seq),
    operation: String(row.operation) as OutboxOperation,
    dataClass: String(row.dataclass),
    ...(row.entity_key !== null && row.entity_key !== undefined ? { entityKey: String(row.entity_key) } : {}),
    payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
    ...(numberOrUndefined(row.base_stamp) !== undefined ? { baseStamp: Number(row.base_stamp) } : {}),
    ...(typeof row.idempotency_key === "string" ? { idempotencyKey: row.idempotency_key } : {}),
    state: String(row.state) as OutboxState,
    attempts: Number(row.attempts),
    ...(typeof row.last_error === "string" ? { lastError: row.last_error } : {}),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function outboxInsertParams(record: Omit<OutboxRecord, "seq">): SqlValue[] {
  return [
    record.operation,
    record.dataClass,
    record.entityKey ?? null,
    JSON.stringify(record.payload),
    record.baseStamp ?? null,
    record.idempotencyKey ?? null,
    record.state,
    record.attempts,
    record.lastError ?? null,
    record.createdAt,
    record.updatedAt,
  ];
}

/**
 * SQL table operations bound to one server/user partition. The same methods
 * are exposed by `OfflineDatabase` and by transactional handles so optimistic
 * cache changes and outbox insertion share one SQLite transaction.
 */
export class OfflineTables {
  readonly partition: OfflinePartition;

  constructor(
    protected readonly driver: SqliteDriver,
    partition: OfflinePartition,
    protected readonly clock: () => number = Date.now,
  ) {
    this.partition = partition;
  }

  protected p(): [string, string] {
    return [this.partition.serverId, this.partition.userId];
  }

  async saveCatalog(hash: string, json: string, fetchedAt = this.clock()): Promise<void> {
    const [serverId, userId] = this.p();
    await this.driver.execute(
      `INSERT INTO _4d_catalog (server_id, user_id, hash, json, fetched_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(server_id, user_id) DO UPDATE SET hash = excluded.hash, json = excluded.json, fetched_at = excluded.fetched_at`,
      [serverId, userId, hash, json, fetchedAt],
    );
  }

  async loadCatalog(): Promise<CachedCatalog | null> {
    const [serverId, userId] = this.p();
    const rows = await this.driver.query(
      "SELECT hash, json, fetched_at FROM _4d_catalog WHERE server_id = ? AND user_id = ?",
      [serverId, userId],
    );
    const row = rows[0];
    if (!row) return null;
    return { hash: String(row.hash), json: String(row.json), fetchedAt: Number(row.fetched_at) };
  }

  async getEntity(dataClass: string, key: FourDKey): Promise<CachedEntity | null> {
    const [serverId, userId] = this.p();
    const rows = await this.driver.query(
      "SELECT * FROM _4d_entity WHERE server_id = ? AND user_id = ? AND dataclass = ? AND entity_key = ?",
      [serverId, userId, dataClass, String(key)],
    );
    return rows[0] ? mapEntityRow(rows[0]) : null;
  }

  async putEntity(
    dataClass: string,
    wire: Record<string, unknown>,
    options: { dirty?: boolean; deleted?: boolean; force?: boolean } = {},
  ): Promise<{ written: boolean; record: CachedEntity }> {
    const keyValue = wire.__KEY;
    if (keyValue === undefined || keyValue === null || keyValue === "") {
      throw new FourDError("validation", "Cached entities require __KEY");
    }
    const key = String(keyValue);
    const existing = await this.getEntity(dataClass, key);
    if (existing?.dirty && options.force !== true) {
      return { written: false, record: existing };
    }
    const [serverId, userId] = this.p();
    const now = this.clock();
    const stamp = numberOrUndefined(wire.__STAMP);
    const timestamp = typeof wire.__TIMESTAMP === "string" ? wire.__TIMESTAMP : null;
    const dirty = options.dirty ?? existing?.dirty ?? false;
    const deleted = options.deleted ?? false;
    const normalized: Record<string, unknown> = { ...wire, __KEY: key };
    await this.driver.execute(
      `INSERT INTO _4d_entity
         (server_id, user_id, dataclass, entity_key, stamp, timestamp, json, dirty, deleted, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(server_id, user_id, dataclass, entity_key) DO UPDATE SET
         stamp = excluded.stamp, timestamp = excluded.timestamp, json = excluded.json,
         dirty = excluded.dirty, deleted = excluded.deleted, updated_at = excluded.updated_at`,
      [serverId, userId, dataClass, key, stamp ?? null, timestamp, JSON.stringify(normalized), dirty ? 1 : 0, deleted ? 1 : 0, now],
    );
    return {
      written: true,
      record: {
        dataClass,
        key,
        ...(stamp !== undefined ? { stamp } : {}),
        ...(timestamp !== null ? { timestamp } : {}),
        wire: normalized,
        dirty,
        deleted,
        updatedAt: now,
      },
    };
  }

  async removeEntity(dataClass: string, key: FourDKey): Promise<void> {
    const [serverId, userId] = this.p();
    await this.driver.execute(
      "DELETE FROM _4d_entity WHERE server_id = ? AND user_id = ? AND dataclass = ? AND entity_key = ?",
      [serverId, userId, dataClass, String(key)],
    );
  }

  async listDirtyEntities(dataClass?: string): Promise<CachedEntity[]> {
    const [serverId, userId] = this.p();
    const rows = dataClass
      ? await this.driver.query(
          "SELECT * FROM _4d_entity WHERE server_id = ? AND user_id = ? AND dataclass = ? AND dirty = 1 ORDER BY dataclass, entity_key",
          [serverId, userId, dataClass],
        )
      : await this.driver.query(
          "SELECT * FROM _4d_entity WHERE server_id = ? AND user_id = ? AND dirty = 1 ORDER BY dataclass, entity_key",
          [serverId, userId],
        );
    return rows.map(mapEntityRow);
  }

  async listEntities(dataClass: string): Promise<CachedEntity[]> {
    const [serverId, userId] = this.p();
    const rows = await this.driver.query(
      "SELECT * FROM _4d_entity WHERE server_id = ? AND user_id = ? AND dataclass = ? ORDER BY entity_key",
      [serverId, userId, dataClass],
    );
    return rows.map(mapEntityRow);
  }

  async markEntityClean(dataClass: string, key: FourDKey): Promise<void> {
    const [serverId, userId] = this.p();
    await this.driver.execute(
      "UPDATE _4d_entity SET dirty = 0, updated_at = ? WHERE server_id = ? AND user_id = ? AND dataclass = ? AND entity_key = ?",
      [this.clock(), serverId, userId, dataClass, String(key)],
    );
  }

  async saveSelection(queryHash: string, snapshot: SelectionSnapshot, fetchedAt = this.clock()): Promise<void> {
    const [serverId, userId] = this.p();
    const value = { ...snapshot, fetchedAt: snapshot.fetchedAt ?? fetchedAt };
    await this.driver.execute(
      `INSERT INTO _4d_selection (server_id, user_id, query_hash, keys_json, fetched_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(server_id, user_id, query_hash) DO UPDATE SET keys_json = excluded.keys_json, fetched_at = excluded.fetched_at`,
      [serverId, userId, queryHash, JSON.stringify(value), value.fetchedAt],
    );
  }

  async loadSelection(queryHash: string): Promise<SelectionSnapshot | null> {
    const [serverId, userId] = this.p();
    const rows = await this.driver.query(
      "SELECT keys_json, fetched_at FROM _4d_selection WHERE server_id = ? AND user_id = ? AND query_hash = ?",
      [serverId, userId, queryHash],
    );
    const row = rows[0];
    if (!row) return null;
    const snapshot = parseJson<SelectionSnapshot>(row.keys_json, { keys: [], count: 0, sent: 0, first: 0 });
    return { ...snapshot, fetchedAt: numberOrUndefined(snapshot.fetchedAt) ?? Number(row.fetched_at) };
  }

  async insertOutbox(entry: OutboxInsert): Promise<OutboxRecord> {
    const now = this.clock();
    const [serverId, userId] = this.p();
    const record: Omit<OutboxRecord, "seq"> = {
      operation: entry.operation,
      dataClass: entry.dataClass,
      ...(entry.entityKey !== undefined ? { entityKey: String(entry.entityKey) } : {}),
      payload: entry.payload,
      ...(entry.baseStamp !== undefined ? { baseStamp: entry.baseStamp } : {}),
      ...(entry.idempotencyKey !== undefined ? { idempotencyKey: entry.idempotencyKey } : {}),
      state: entry.state ?? "pending",
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    };
    const result = await this.driver.execute(
      `INSERT INTO _4d_outbox
         (server_id, user_id, operation, dataclass, entity_key, payload_json, base_stamp,
          idempotency_key, state, attempts, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [serverId, userId, ...outboxInsertParams(record)],
    );
    return { seq: Number(result.lastInsertRowid), ...record };
  }

  async listOutbox(options: { states?: readonly OutboxState[]; limit?: number } = {}): Promise<OutboxRecord[]> {
    const [serverId, userId] = this.p();
    const params: SqlValue[] = [serverId, userId];
    let sql = "SELECT * FROM _4d_outbox WHERE server_id = ? AND user_id = ?";
    if (options.states && options.states.length > 0) {
      sql += ` AND state IN (${options.states.map(() => "?").join(", ")})`;
      params.push(...options.states);
    }
    sql += " ORDER BY seq ASC";
    if (options.limit !== undefined) {
      sql += " LIMIT ?";
      params.push(options.limit);
    }
    return (await this.driver.query(sql, params)).map(mapOutboxRow);
  }

  async getOutbox(seq: number): Promise<OutboxRecord | null> {
    const [serverId, userId] = this.p();
    const rows = await this.driver.query(
      "SELECT * FROM _4d_outbox WHERE server_id = ? AND user_id = ? AND seq = ?",
      [serverId, userId, seq],
    );
    return rows[0] ? mapOutboxRow(rows[0]) : null;
  }

  async updateOutbox(
    seq: number,
    patch: {
      state?: OutboxState;
      attempts?: number;
      lastError?: string | null;
      entityKey?: string | null;
      payload?: Record<string, unknown>;
    },
  ): Promise<void> {
    const fields: string[] = [];
    const params: SqlValue[] = [];
    if (patch.state !== undefined) {
      fields.push("state = ?");
      params.push(patch.state);
    }
    if (patch.attempts !== undefined) {
      fields.push("attempts = ?");
      params.push(patch.attempts);
    }
    if (patch.lastError !== undefined) {
      fields.push("last_error = ?");
      params.push(patch.lastError);
    }
    if (patch.entityKey !== undefined) {
      fields.push("entity_key = ?");
      params.push(patch.entityKey);
    }
    if (patch.payload !== undefined) {
      fields.push("payload_json = ?");
      params.push(JSON.stringify(patch.payload));
    }
    fields.push("updated_at = ?");
    params.push(this.clock());
    const [serverId, userId] = this.p();
    params.push(serverId, userId, seq);
    await this.driver.execute(
      `UPDATE _4d_outbox SET ${fields.join(", ")} WHERE server_id = ? AND user_id = ? AND seq = ?`,
      params,
    );
  }

  async requeueOutbox(seq: number): Promise<void> {
    await this.updateOutbox(seq, { state: "pending", lastError: null });
  }

  async recoverInFlight(): Promise<number> {
    const [serverId, userId] = this.p();
    const result = await this.driver.execute(
      `UPDATE _4d_outbox SET state = 'failed', last_error = ?, updated_at = ?
       WHERE server_id = ? AND user_id = ? AND state = 'inFlight'`,
      [
        JSON.stringify({ kind: "unknownOutcome", message: "The process stopped while the operation was in flight; automatic replay is unsafe" }),
        this.clock(),
        serverId,
        userId,
      ],
    );
    return result.changes;
  }

  /** Rewrite a locally-created key to the key assigned by the server. */
  async remapEntityKey(dataClass: string, oldKey: string, newKey: string): Promise<void> {
    if (oldKey === newKey) return;
    const old = await this.getEntity(dataClass, oldKey);
    if (old) {
      await this.removeEntity(dataClass, oldKey);
      await this.putEntity(dataClass, { ...old.wire, __KEY: newKey }, { dirty: old.dirty, deleted: old.deleted, force: true });
    }
    const [serverId, userId] = this.p();
    await this.driver.execute(
      "UPDATE _4d_outbox SET entity_key = ?, updated_at = ? WHERE server_id = ? AND user_id = ? AND dataclass = ? AND entity_key = ?",
      [newKey, this.clock(), serverId, userId, dataClass, oldKey],
    );
    const selections = await this.driver.query(
      "SELECT query_hash, keys_json FROM _4d_selection WHERE server_id = ? AND user_id = ?",
      [serverId, userId],
    );
    for (const row of selections) {
      const snapshot = parseJson<SelectionSnapshot>(row.keys_json, { keys: [], count: 0, sent: 0, first: 0 });
      if (!snapshot.keys.includes(oldKey)) continue;
      snapshot.keys = snapshot.keys.map((key) => (key === oldKey ? newKey : key));
      await this.driver.execute(
        "UPDATE _4d_selection SET keys_json = ? WHERE server_id = ? AND user_id = ? AND query_hash = ?",
        [JSON.stringify(snapshot), serverId, userId, String(row.query_hash)],
      );
    }
  }

  async getSyncState(scopeId: string): Promise<{ cursor?: string; lastSyncAt?: number } | null> {
    const [serverId, userId] = this.p();
    const rows = await this.driver.query(
      "SELECT cursor, last_sync_at FROM _4d_sync_state WHERE server_id = ? AND user_id = ? AND scope_id = ?",
      [serverId, userId, scopeId],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      ...(typeof row.cursor === "string" ? { cursor: row.cursor } : {}),
      ...(row.last_sync_at !== null && row.last_sync_at !== undefined ? { lastSyncAt: Number(row.last_sync_at) } : {}),
    };
  }

  async setSyncState(scopeId: string, cursor: string | null, lastSyncAt = this.clock()): Promise<void> {
    const [serverId, userId] = this.p();
    await this.driver.execute(
      `INSERT INTO _4d_sync_state (server_id, user_id, scope_id, cursor, last_sync_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(server_id, user_id, scope_id) DO UPDATE SET cursor = excluded.cursor, last_sync_at = excluded.last_sync_at`,
      [serverId, userId, scopeId, cursor, lastSyncAt],
    );
  }

  async saveBlob(record: CachedBlob, serverId = this.partition.serverId, userId = this.partition.userId): Promise<void> {
    await this.driver.execute(
      `INSERT INTO _4d_blob (server_id, user_id, dataclass, entity_key, attribute, file_path, etag, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(server_id, user_id, dataclass, entity_key, attribute) DO UPDATE SET
         file_path = excluded.file_path, etag = excluded.etag, fetched_at = excluded.fetched_at`,
      [serverId, userId, record.dataClass, record.entityKey, record.attribute, record.filePath, record.etag ?? null, record.fetchedAt],
    );
  }

  async getBlob(dataClass: string, entityKey: string, attribute: string): Promise<CachedBlob | null> {
    const [serverId, userId] = this.p();
    const rows = await this.driver.query(
      "SELECT * FROM _4d_blob WHERE server_id = ? AND user_id = ? AND dataclass = ? AND entity_key = ? AND attribute = ?",
      [serverId, userId, dataClass, entityKey, attribute],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      dataClass,
      entityKey,
      attribute,
      filePath: String(row.file_path),
      ...(typeof row.etag === "string" ? { etag: row.etag } : {}),
      fetchedAt: Number(row.fetched_at),
    };
  }

  async deleteBlob(dataClass: string, entityKey: string, attribute: string): Promise<void> {
    const [serverId, userId] = this.p();
    await this.driver.execute(
      "DELETE FROM _4d_blob WHERE server_id = ? AND user_id = ? AND dataclass = ? AND entity_key = ? AND attribute = ?",
      [serverId, userId, dataClass, entityKey, attribute],
    );
  }

  async addConflict(
    dataClass: string,
    conflict: FourDConflict<unknown>,
    outboxSeq?: number,
  ): Promise<StoredConflict> {
    const [serverId, userId] = this.p();
    const createdAt = this.clock();
    const result = await this.driver.execute(
      `INSERT INTO _4d_conflict
         (server_id, user_id, dataclass, entity_key, base_json, local_json, server_json,
          base_stamp, server_stamp, conflicting_attributes_json, outbox_seq, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        serverId,
        userId,
        dataClass,
        conflict.entityKey,
        conflict.base === null ? null : JSON.stringify(conflict.base),
        conflict.local === null ? null : JSON.stringify(conflict.local),
        conflict.server === null ? null : JSON.stringify(conflict.server),
        conflict.baseStamp ?? null,
        conflict.serverStamp ?? null,
        JSON.stringify(conflict.conflictingAttributes),
        outboxSeq ?? null,
        createdAt,
      ],
    );
    return { ...conflict, id: Number(result.lastInsertRowid), dataClass, ...(outboxSeq !== undefined ? { outboxSeq } : {}), createdAt };
  }

  async listConflicts(dataClass?: string, limit = 100): Promise<StoredConflict[]> {
    const [serverId, userId] = this.p();
    const params: SqlValue[] = [serverId, userId];
    let sql = "SELECT * FROM _4d_conflict WHERE server_id = ? AND user_id = ?";
    if (dataClass) {
      sql += " AND dataclass = ?";
      params.push(dataClass);
    }
    sql += " ORDER BY created_at ASC, id ASC LIMIT ?";
    params.push(limit);
    const rows = await this.driver.query(sql, params);
    return rows.map((row) => {
      const base = parseJson<Record<string, unknown> | null>(row.base_json, null);
      const local = parseJson<Record<string, unknown> | null>(row.local_json, null);
      const server = parseJson<Record<string, unknown> | null>(row.server_json, null);
      return {
        id: Number(row.id),
        dataClass: String(row.dataclass),
        entityKey: String(row.entity_key),
        base,
        local: local ?? {},
        server,
        ...(numberOrUndefined(row.base_stamp) !== undefined ? { baseStamp: Number(row.base_stamp) } : {}),
        ...(numberOrUndefined(row.server_stamp) !== undefined ? { serverStamp: Number(row.server_stamp) } : {}),
        conflictingAttributes: parseJson<string[]>(row.conflicting_attributes_json, []),
        ...(row.outbox_seq !== null && row.outbox_seq !== undefined ? { outboxSeq: Number(row.outbox_seq) } : {}),
        createdAt: Number(row.created_at),
      };
    });
  }

  async deleteConflict(id: number): Promise<void> {
    const [serverId, userId] = this.p();
    await this.driver.execute(
      "DELETE FROM _4d_conflict WHERE server_id = ? AND user_id = ? AND id = ?",
      [serverId, userId, id],
    );
  }

  /** Remove all cache/outbox/sync state for this server/user partition. */
  async clearPartition(): Promise<void> {
    const [serverId, userId] = this.p();
    for (const table of [
      "_4d_catalog",
      "_4d_entity",
      "_4d_selection",
      "_4d_outbox",
      "_4d_sync_state",
      "_4d_blob",
      "_4d_conflict",
    ]) {
      await this.driver.execute(`DELETE FROM ${table} WHERE server_id = ? AND user_id = ?`, [serverId, userId]);
    }
  }
}

/** Database handle adding migrations, transactions and in-flight recovery. */
export class OfflineDatabase extends OfflineTables {
  private initialized?: Promise<void>;

  constructor(options: OfflineDatabaseOptions) {
    if (!options.serverId || !options.userId) {
      throw new FourDError("validation", "OfflineDatabase requires serverId and userId");
    }
    super(options.driver, { serverId: options.serverId, userId: options.userId }, options.clock ?? Date.now);
  }

  initialize(): Promise<void> {
    this.initialized ??= (async () => {
      await migrate(this.driver, this.clock);
      await this.recoverInFlight();
    })();
    return this.initialized;
  }

  async transaction<T>(work: (tx: OfflineTables) => Promise<T>): Promise<T> {
    await this.initialize();
    return this.driver.transaction((txDriver) => work(new OfflineTables(txDriver, this.partition, this.clock)));
  }

  /**
   * Import a codegen-exported seed once per catalog hash. It never overwrites a
   * dirty local row and records the imported hash in the sync-state table.
   */
  async importSeed(seed: FourDSeedSnapshot, options: { skipIfApplied?: boolean } = {}): Promise<SeedImportResult> {
    await this.initialize();
    const marker = `seed:${seed.catalogHash}`;
    return this.transaction(async (tx) => {
      if (options.skipIfApplied !== false && (await tx.getSyncState(marker))) {
        return { imported: false, entities: 0, scopes: 0 };
      }
      let entities = 0;
      for (const scope of seed.scopes) {
        for (const item of scope.items) {
          const key = item.__KEY;
          if (key === undefined || key === null || key === "") {
            throw new FourDError("validation", `Seed scope ${scope.name} contains an entity without __KEY`);
          }
          const result = await tx.putEntity(scope.dataClass, item, { force: false, dirty: false });
          if (result.written) entities += 1;
        }
      }
      await tx.setSyncState(marker, seed.catalogVersion ?? String(seed.catalogHash), Date.now());
      return { imported: true, entities, scopes: seed.scopes.length };
    });
  }

  /** Explicitly recover after a crash; the default initialize also calls it once. */
  async recoverUnknownOutcomes(): Promise<number> {
    await this.initialize();
    return this.recoverInFlight();
  }

  async close(): Promise<void> {
    await this.driver.close?.();
  }
}
