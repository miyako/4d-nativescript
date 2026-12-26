export type SqlValue = string | number | bigint | boolean | null | Uint8Array;

export interface SqlRunResult {
  changes: number;
  lastInsertRowid?: number | bigint;
}

/**
 * Minimal async SQLite contract. The offline package never imports a SQLite
 * library; NativeScript applications inject a driver backed by their chosen
 * native SQLite plugin, while Node tooling can use `@miyako/4d-offline/node`.
 */
export interface SqliteDriver {
  execute(sql: string, params?: readonly SqlValue[]): Promise<SqlRunResult>;
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: readonly SqlValue[],
  ): Promise<T[]>;
  /** Run work atomically. Nested use must reuse the transaction driver passed in. */
  transaction<T>(work: (tx: SqliteDriver) => Promise<T>): Promise<T>;
  close?(): Promise<void>;
}

export function normalizeSqlValue(value: unknown): SqlValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") {
    return value;
  }
  if (value instanceof Uint8Array) return value;
  return JSON.stringify(value);
}
