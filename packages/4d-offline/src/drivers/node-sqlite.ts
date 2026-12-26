import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncType, SQLInputValue } from "node:sqlite";
import type { SqliteDriver, SqlRunResult, SqlValue } from "../database/driver.js";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");

function bindings(params: readonly SqlValue[] | undefined): SQLInputValue[] {
  return (params ?? []).map((value) => {
    if (typeof value === "boolean") return value ? 1 : 0;
    return value as SQLInputValue;
  });
}

/**
 * Node-only adapter for tests, CLI tooling and the reference server. It is
 * exported from `@miyako/4d-offline/node`, never from the mobile entry point.
 */
export class NodeSqliteDriver implements SqliteDriver {
  private readonly db: DatabaseSyncType;
  private readonly ownsConnection: boolean;
  private inTransaction: boolean;

  constructor(file = ":memory:") {
    this.db = new DatabaseSync(file);
    this.ownsConnection = true;
    this.inTransaction = false;
  }

  private static forTransaction(db: DatabaseSyncType): NodeSqliteDriver {
    const driver = Object.create(NodeSqliteDriver.prototype) as NodeSqliteDriver;
    Object.defineProperty(driver, "db", { value: db });
    Object.defineProperty(driver, "ownsConnection", { value: false });
    Object.defineProperty(driver, "inTransaction", { value: true });
    return driver;
  }

  async execute(sql: string, params?: readonly SqlValue[]): Promise<SqlRunResult> {
    const result = this.db.prepare(sql).run(...bindings(params));
    return {
      changes: Number(result.changes),
      lastInsertRowid: result.lastInsertRowid,
    };
  }

  async query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: readonly SqlValue[],
  ): Promise<T[]> {
    return this.db.prepare(sql).all(...bindings(params)) as T[];
  }

  async transaction<T>(work: (tx: SqliteDriver) => Promise<T>): Promise<T> {
    if (this.inTransaction) {
      throw new Error("Nested SQLite transactions are not allowed; reuse the transaction driver passed to work");
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = await work(NodeSqliteDriver.forTransaction(this.db));
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Preserve the original error.
      }
      throw error;
    }
  }

  async close(): Promise<void> {
    if (this.ownsConnection) this.db.close();
  }
}
