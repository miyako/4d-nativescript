import {
  FourDConflictError,
  FourDNetworkError,
  FourDSelection,
  type DataClass,
  type Selection,
} from "@miyako/4d-core";

export interface FakeEntity {
  key: string;
  stamp?: number;
  toWire(): Record<string, unknown>;
  __KEY: string;
  __STAMP?: number;
  [name: string]: unknown;
}

function entity(wire: Record<string, unknown>): FakeEntity {
  const copy = { ...wire };
  return {
    ...copy,
    key: String(copy.__KEY),
    ...(typeof copy.__STAMP === "number" ? { stamp: copy.__STAMP } : {}),
    __KEY: String(copy.__KEY),
    ...(typeof copy.__STAMP === "number" ? { __STAMP: copy.__STAMP } : {}),
    toWire: () => ({ ...copy }),
  };
}

export class FakeServer {
  readonly rows = new Map<string, Record<string, unknown>>();
  readonly calls: { kind: string; key?: string; values?: unknown }[] = [];
  nextKey = 1;
  nextStamp = 1;
  listError: unknown;
  writeError: unknown;
  listCount = 0;
  getCount = 0;

  constructor(name: string, initial: Record<string, unknown>[] = []) {
    this.name = name;
    for (const wire of initial) {
      this.rows.set(String(wire.__KEY), { ...wire });
      if (typeof wire.__STAMP === "number") this.nextStamp = Math.max(this.nextStamp, wire.__STAMP + 1);
    }
  }

  readonly name: string;

  selection(rows: Record<string, unknown>[] = [...this.rows.values()]): Selection<object> {
    const entities = rows.map(entity) as unknown as import("@miyako/4d-core").Entity<object>[];
    return new FourDSelection<object>({
      entities,
      count: rows.length,
      sent: rows.length,
      first: 0,
      raw: rows,
      pageSize: 100,
    });
  }

  get dataClass(): DataClass<object> {
    return {
    name: this.name,
    list: async (): Promise<Selection<object>> => {
      this.listCount += 1;
      if (this.listError) throw this.listError;
      return this.selection();
    },
    get: async (key: string): Promise<FakeEntity> => {
      this.getCount += 1;
      const found = this.rows.get(String(key));
      if (!found) {
        const { FourDNotFoundError } = await import("@miyako/4d-core");
        throw new FourDNotFoundError("not found");
      }
      return entity(found);
    },
    create: async (values: Record<string, unknown>): Promise<FakeEntity> => {
      this.calls.push({ kind: "create", values });
      if (this.writeError) throw this.writeError;
      const key = `server-${this.nextKey++}`;
      const wire = { ...values, __KEY: key, __STAMP: this.nextStamp++ };
      this.rows.set(key, wire);
      return entity(wire);
    },
    update: async (
      target: { __KEY: string; __STAMP?: number },
      changes: Record<string, unknown>,
    ): Promise<FakeEntity> => {
      this.calls.push({ kind: "update", key: String(target.__KEY), values: changes });
      if (this.writeError) throw this.writeError;
      const current = this.rows.get(String(target.__KEY));
      if (!current) throw new Error("missing entity");
      if (current.__STAMP !== target.__STAMP) {
        throw new FourDConflictError("stale stamp", {
          serverCode: 2016,
          baseStamp: target.__STAMP,
          serverStamp: typeof current.__STAMP === "number" ? current.__STAMP : undefined,
          server: { ...current },
          base: null,
        });
      }
      const wire = {
        ...current,
        ...changes,
        __KEY: current.__KEY,
        __STAMP: Number(current.__STAMP ?? 0) + 1,
      };
      this.rows.set(String(current.__KEY), wire);
      return entity(wire);
    },
    delete: async (key: string): Promise<void> => {
      this.calls.push({ kind: "delete", key: String(key) });
      if (this.writeError) throw this.writeError;
      this.rows.delete(String(key));
    },
      hydrate: (wires: readonly Record<string, unknown>[]) => wires.map((wire) => entity(wire)),
    } as unknown as DataClass<object>;
  }

  setWriteUnknown(): void {
    this.writeError = new FourDNetworkError("write outcome unknown", { details: { outcome: "unknown" } });
  }
}
