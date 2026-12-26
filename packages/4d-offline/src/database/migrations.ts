import type { SqliteDriver } from "./driver.js";

export interface Migration {
  version: number;
  name: string;
  statements: readonly string[];
}

const initialSchema = `
CREATE TABLE IF NOT EXISTS _4d_catalog (
  server_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  hash TEXT NOT NULL,
  json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (server_id, user_id)
)
`;

const entityTable = `
CREATE TABLE IF NOT EXISTS _4d_entity (
  server_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  dataclass TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  stamp INTEGER,
  timestamp TEXT,
  json TEXT NOT NULL,
  dirty INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (server_id, user_id, dataclass, entity_key)
)
`;

const selectionTable = `
CREATE TABLE IF NOT EXISTS _4d_selection (
  server_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  query_hash TEXT NOT NULL,
  keys_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (server_id, user_id, query_hash)
)
`;

const outboxTable = `
CREATE TABLE IF NOT EXISTS _4d_outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  dataclass TEXT NOT NULL,
  entity_key TEXT,
  payload_json TEXT NOT NULL,
  base_stamp INTEGER,
  idempotency_key TEXT,
  state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
)
`;

const syncStateTable = `
CREATE TABLE IF NOT EXISTS _4d_sync_state (
  server_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  cursor TEXT,
  last_sync_at INTEGER,
  PRIMARY KEY (server_id, user_id, scope_id)
)
`;

const blobTable = `
CREATE TABLE IF NOT EXISTS _4d_blob (
  server_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  dataclass TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  attribute TEXT NOT NULL,
  file_path TEXT NOT NULL,
  etag TEXT,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (server_id, user_id, dataclass, entity_key, attribute)
)
`;

const conflictTable = `
CREATE TABLE IF NOT EXISTS _4d_conflict (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  dataclass TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  base_json TEXT,
  local_json TEXT,
  server_json TEXT,
  base_stamp INTEGER,
  server_stamp INTEGER,
  conflicting_attributes_json TEXT NOT NULL,
  outbox_seq INTEGER,
  created_at INTEGER NOT NULL
)
`;

/** Ordered, forward-only migrations. Never edit a released migration in place. */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "initial-offline-schema",
    statements: [
      initialSchema,
      entityTable,
      selectionTable,
      outboxTable,
      syncStateTable,
      blobTable,
      conflictTable,
      "CREATE INDEX IF NOT EXISTS _4d_entity_updated ON _4d_entity (server_id, user_id, dataclass, updated_at)",
      "CREATE INDEX IF NOT EXISTS _4d_entity_dirty ON _4d_entity (server_id, user_id, dirty)",
      "CREATE INDEX IF NOT EXISTS _4d_outbox_order ON _4d_outbox (server_id, user_id, state, seq)",
      "CREATE INDEX IF NOT EXISTS _4d_outbox_entity ON _4d_outbox (server_id, user_id, dataclass, entity_key, seq)",
      "CREATE INDEX IF NOT EXISTS _4d_conflict_partition ON _4d_conflict (server_id, user_id, dataclass, entity_key)",
    ],
  },
];

const migrationTable = `
CREATE TABLE IF NOT EXISTS _4d_schema_migration (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at INTEGER NOT NULL
)
`;

export async function migrate(driver: SqliteDriver, now: () => number = Date.now): Promise<number> {
  await driver.execute(migrationTable);
  const rows = await driver.query<{ version: number }>("SELECT version FROM _4d_schema_migration ORDER BY version");
  let currentVersion = rows.length > 0 ? Number(rows[rows.length - 1]?.version ?? 0) : 0;
  for (const migration of MIGRATIONS) {
    if (migration.version <= currentVersion) continue;
    await driver.transaction(async (tx) => {
      for (const statement of migration.statements) await tx.execute(statement);
      await tx.execute("INSERT INTO _4d_schema_migration (version, name, applied_at) VALUES (?, ?, ?)", [
        migration.version,
        migration.name,
        now(),
      ]);
    });
    currentVersion = migration.version;
  }
  return currentVersion;
}
