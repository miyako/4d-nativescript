import {
  FourDError,
  isFourDError,
  resolveConflict,
  type ConflictMerger,
  type ConflictResolutionStrategy,
  type DataClass,
  type FourDConflict,
  type FourDKey,
  type FourDSelection,
} from "@miyako/4d-core";
import type {
  OfflineDatabase,
  OutboxOperation,
  OutboxRecord,
  StoredConflict,
} from "../database/offline-database.js";

export type DataClassLookup =
  | Record<string, DataClass<object>>
  | ((name: string) => DataClass<object> | undefined);

export interface EnqueueOptions {
  idempotencyKey?: string | false;
  signal?: AbortSignal;
}

export interface EnqueueUpdateOptions extends EnqueueOptions {
  /** Usually taken from the cached entity; supplied explicitly for an uncached edit. */
  baseStamp?: number;
}

export interface ReplayOptions {
  dataClasses: DataClassLookup;
  functions?: (record: OutboxRecord) => Promise<unknown>;
  limit?: number;
  signal?: AbortSignal;
}

export interface ReplayResult {
  attempted: number;
  completed: number;
  conflicts: number;
  failed: number;
  /** Set when replay stopped to preserve operation ordering. */
  stoppedBy?: { seq: number; state: "failed" | "conflict"; error: unknown };
  remainingPending: number;
}

export interface ConflictResolutionOptions {
  dataClasses: DataClassLookup;
  merge?: ConflictMerger<Record<string, unknown>>;
  /** Required for manual resolution. */
  value?: Record<string, unknown>;
}

function lookupDataClass(lookup: DataClassLookup, name: string): DataClass<object> {
  const found = typeof lookup === "function" ? lookup(name) : lookup[name];
  if (!found) throw new FourDError("validation", `No data class registered for ${name}`, { operation: "offline:outbox" });
  return found;
}

export function newIdempotencyKey(prefix = "offline"): string {
  const random =
    globalThis.crypto && typeof globalThis.crypto.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}:${random}`;
}

export function newLocalKey(): string {
  return `local:${newIdempotencyKey("key")}`;
}

export function stripProtocolMeta<T extends Record<string, unknown>>(value: T | null | undefined): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (!value) return result;
  for (const [key, entry] of Object.entries(value)) {
    if (!key.startsWith("__")) result[key] = entry;
  }
  return result;
}

function errorEnvelope(error: unknown): Record<string, unknown> {
  if (isFourDError(error)) {
    return {
      kind: error.kind,
      message: error.message,
      ...(error.status !== undefined ? { status: error.status } : {}),
      ...(error.serverCode !== undefined ? { serverCode: error.serverCode } : {}),
      ...(error.serverMessage !== undefined ? { serverMessage: error.serverMessage } : {}),
      ...(error.details !== undefined ? { details: error.details } : {}),
    };
  }
  return { kind: "unknown", message: error instanceof Error ? error.message : String(error) };
}

function isUnknownOutcome(error: unknown): boolean {
  if (!isFourDError(error)) return false;
  if (error.kind === "network" || error.kind === "timeout") return true;
  return error.details?.outcome === "unknown";
}

/**
 * Durable optimistic mutation queue. Every enqueue writes the local entity and
 * the outbox row in one transaction. Replay is ordered; the first failure or
 * conflict stops the queue so later dependent operations cannot leapfrog it.
 */
export class OfflineOutbox {
  constructor(private readonly database: OfflineDatabase) {}

  async enqueueCreate<T extends object>(
    dataClass: DataClass<T>,
    values: Partial<T>,
    options: EnqueueOptions = {},
  ): Promise<{ record: OutboxRecord; localKey: string }> {
    return this.database.transaction(async (tx) => {
      const payload = { ...(values as Record<string, unknown>) };
      const localKey = newLocalKey();
      const wire: Record<string, unknown> = { ...payload, __KEY: localKey };
      await tx.putEntity(dataClass.name, wire, { dirty: true, force: true });
      const record = await tx.insertOutbox({
        operation: "create",
        dataClass: dataClass.name,
        entityKey: localKey,
        payload,
        ...(options.idempotencyKey !== false
          ? { idempotencyKey: options.idempotencyKey ?? newIdempotencyKey("create") }
          : {}),
      });
      return { record, localKey };
    });
  }

  async enqueueUpdate<T extends object>(
    dataClass: DataClass<T>,
    key: FourDKey,
    changes: Partial<T>,
    options: EnqueueUpdateOptions = {},
  ): Promise<OutboxRecord> {
    return this.database.transaction(async (tx) => {
      const existing = await tx.getEntity(dataClass.name, key);
      if (!existing || existing.deleted) {
        throw new FourDError("not-found", `Cannot queue update for uncached ${dataClass.name} ${String(key)}`, {
          operation: "offline:enqueue",
        });
      }
      const payload = { ...(changes as Record<string, unknown>) };
      const wire = { ...existing.wire, ...payload };
      await tx.putEntity(dataClass.name, wire, { dirty: true, force: true });
      const baseStamp = options.baseStamp ?? existing.stamp;
      return tx.insertOutbox({
        operation: "update",
        dataClass: dataClass.name,
        entityKey: String(key),
        payload,
        ...(baseStamp !== undefined ? { baseStamp } : {}),
        ...(options.idempotencyKey !== false
          ? { idempotencyKey: options.idempotencyKey ?? newIdempotencyKey("update") }
          : {}),
      });
    });
  }

  async enqueueDelete<T extends object>(
    dataClass: DataClass<T>,
    key: FourDKey,
    options: EnqueueOptions = {},
  ): Promise<OutboxRecord> {
    return this.database.transaction(async (tx) => {
      const existing = await tx.getEntity(dataClass.name, key);
      if (!existing) {
        throw new FourDError("not-found", `Cannot queue delete for uncached ${dataClass.name} ${String(key)}`, {
          operation: "offline:enqueue",
        });
      }
      await tx.putEntity(dataClass.name, existing.wire, { dirty: true, deleted: true, force: true });
      return tx.insertOutbox({
        operation: "delete",
        dataClass: dataClass.name,
        entityKey: String(key),
        payload: {},
        ...(existing.stamp !== undefined ? { baseStamp: existing.stamp } : {}),
        ...(options.idempotencyKey !== false
          ? { idempotencyKey: options.idempotencyKey ?? newIdempotencyKey("delete") }
          : {}),
      });
    });
  }

  /**
   * Server functions are never queued by a generic cache API. Callers must use
   * this explicit method and are responsible for the function's idempotency
   * contract and for supplying a replay executor.
   */
  async enqueueFunction(
    dataClass: string,
    name: string,
    args: readonly unknown[] = [],
    options: { entityKey?: FourDKey; idempotencyKey?: string | false } = {},
  ): Promise<OutboxRecord> {
    return this.database.insertOutbox({
      operation: "call",
      dataClass,
      ...(options.entityKey !== undefined ? { entityKey: String(options.entityKey) } : {}),
      payload: { function: name, args: [...args] },
      ...(options.idempotencyKey !== false
        ? { idempotencyKey: options.idempotencyKey ?? newIdempotencyKey("call") }
        : {}),
    });
  }

  async list(options: { states?: readonly OutboxRecord["state"][]; limit?: number } = {}): Promise<OutboxRecord[]> {
    return this.database.listOutbox(options);
  }

  async replay(options: ReplayOptions): Promise<ReplayResult> {
    await this.database.initialize();
    const result: ReplayResult = { attempted: 0, completed: 0, conflicts: 0, failed: 0, remainingPending: 0 };
    const pending = await this.database.listOutbox({
      states: ["pending"],
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
    });
    for (const queued of pending) {
      if (options.signal?.aborted) {
        result.stoppedBy = { seq: queued.seq, state: "failed", error: new FourDError("aborted", "Outbox replay was cancelled") };
        break;
      }
      // A create completion rewrites later records' local keys to the server key.
      // Re-read every record so dependent operations use the remapped key.
      const record = await this.database.getOutbox(queued.seq);
      if (!record || record.state !== "pending") continue;
      const dataClass = lookupDataClass(options.dataClasses, record.dataClass);
      const attempts = record.attempts + 1;
      await this.database.updateOutbox(record.seq, { state: "inFlight", attempts });
      result.attempted += 1;
      try {
        await this.execute(record, dataClass, options);
        await this.database.updateOutbox(record.seq, {
          state: "completed",
          attempts,
          lastError: null,
        });
        result.completed += 1;
      } catch (error) {
        if (isFourDError(error) && error.kind === "conflict") {
          await this.recordConflict(record, error, dataClass);
          result.conflicts += 1;
          result.stoppedBy = { seq: record.seq, state: "conflict", error };
          break;
        }
        const unknown = isUnknownOutcome(error);
        await this.database.updateOutbox(record.seq, {
          state: "failed",
          attempts,
          lastError: JSON.stringify({ ...errorEnvelope(error), ...(unknown ? { unknownOutcome: true } : {}) }),
        });
        result.failed += 1;
        result.stoppedBy = { seq: record.seq, state: "failed", error };
        break;
      }
    }
    result.remainingPending = (await this.database.listOutbox({ states: ["pending", "inFlight"] })).length;
    return result;
  }

  async recoverUnknownOutcomes(): Promise<number> {
    return this.database.recoverInFlight();
  }

  async conflicts(): Promise<StoredConflict[]> {
    return this.database.listConflicts();
  }

  /**
   * Resolve a stored outbox conflict. Client wins and merge fetch the latest
   * server stamp first and submit against that stamp; they never bypass the
   * server's concurrency check.
   */
  async resolveConflict(
    conflictId: number,
    strategy: ConflictResolutionStrategy,
    options: ConflictResolutionOptions,
  ): Promise<void> {
    const all = await this.database.listConflicts();
    const conflict = all.find((item) => item.id === conflictId);
    if (!conflict) {
      throw new FourDError("not-found", `Conflict ${conflictId} was not found`, { operation: "offline:conflict" });
    }
    const dataClass = lookupDataClass(options.dataClasses, conflict.dataClass);
    const key = conflict.entityKey;
    if (strategy === "serverWins") {
      let server = conflict.server as Record<string, unknown> | null;
      if (!server) {
        const current = await dataClass.get(key);
        server = current.toWire();
      }
      await this.database.transaction(async (tx) => {
        await tx.putEntity(conflict.dataClass, server!, { force: true, dirty: false });
        if (conflict.outboxSeq !== undefined) {
          await tx.updateOutbox(conflict.outboxSeq, { state: "completed", lastError: null });
        }
        await tx.deleteConflict(conflict.id);
      });
      return;
    }
    if (strategy === "manual" && !options.value) {
      throw new FourDError("validation", "Manual conflict resolution requires a value", { operation: "offline:conflict" });
    }
    const current = await dataClass.get(key);
    const serverWire = current.toWire();
    const base = stripProtocolMeta(conflict.base as Record<string, unknown> | null);
    const local = stripProtocolMeta(conflict.local as Record<string, unknown> | null);
    const server = stripProtocolMeta(serverWire);
    let value: Record<string, unknown>;
    if (strategy === "manual") {
      value = options.value!;
    } else {
      value = resolveConflict(
        { entityKey: key, base, local, server, conflictingAttributes: conflict.conflictingAttributes },
        strategy,
        options.merge,
      ).value as Record<string, unknown>;
    }
    if (typeof serverWire.__STAMP !== "number") {
      throw new FourDError("conflict", `Server did not return a stamp for ${conflict.dataClass} ${key}`, {
        operation: "offline:conflict",
      });
    }
    const saved = await dataClass.update(
      { __KEY: key, __STAMP: serverWire.__STAMP },
      value as Partial<object>,
      { idempotencyKey: newIdempotencyKey("conflict") },
    );
    await this.database.transaction(async (tx) => {
      await tx.putEntity(conflict.dataClass, saved.toWire(), { force: true, dirty: false });
      if (conflict.outboxSeq !== undefined) {
        await tx.updateOutbox(conflict.outboxSeq, { state: "completed", lastError: null });
      }
      await tx.deleteConflict(conflict.id);
    });
  }

  private async execute(
    record: OutboxRecord,
    dataClass: DataClass<object>,
    options: ReplayOptions,
  ): Promise<void> {
    switch (record.operation as OutboxOperation) {
      case "create": {
        if (!record.entityKey) throw new FourDError("validation", "Create outbox record is missing its local key");
        const created = await dataClass.create(record.payload as Partial<object>, {
          ...(record.idempotencyKey ? { idempotencyKey: record.idempotencyKey } : {}),
        });
        const serverKey = created.key;
        await this.database.transaction(async (tx) => {
          await tx.remapEntityKey(record.dataClass, record.entityKey!, serverKey);
          await tx.putEntity(record.dataClass, created.toWire(), { force: true, dirty: false });
          await tx.updateOutbox(record.seq, { state: "completed", entityKey: serverKey, lastError: null });
          await this.applyRemainingLocalEdits(tx, record.dataClass, serverKey);
        });
        return;
      }
      case "update": {
        if (!record.entityKey) throw new FourDError("validation", "Update outbox record is missing its key");
        let stamp = record.baseStamp;
        if (stamp === undefined) {
          const cached = await this.database.getEntity(record.dataClass, record.entityKey);
          stamp = cached?.stamp;
        }
        if (stamp === undefined) {
          const current = await dataClass.get(record.entityKey);
          stamp = current.stamp;
        }
        const updated = await dataClass.update(
          { __KEY: record.entityKey, __STAMP: stamp },
          record.payload as Partial<object>,
          { ...(record.idempotencyKey ? { idempotencyKey: record.idempotencyKey } : {}) },
        );
        await this.database.transaction(async (tx) => {
          await tx.putEntity(record.dataClass, updated.toWire(), { force: true, dirty: false });
          await tx.updateOutbox(record.seq, { state: "completed", lastError: null });
          await this.applyRemainingLocalEdits(tx, record.dataClass, record.entityKey!);
        });
        return;
      }
      case "delete": {
        if (!record.entityKey) throw new FourDError("validation", "Delete outbox record is missing its key");
        await dataClass.delete(record.entityKey, {
          ...(record.idempotencyKey ? { idempotencyKey: record.idempotencyKey } : {}),
        });
        await this.database.transaction(async (tx) => {
          await tx.removeEntity(record.dataClass, record.entityKey!);
          await tx.updateOutbox(record.seq, { state: "completed", lastError: null });
        });
        return;
      }
      case "call": {
        if (!options.functions) {
          throw new FourDError("unsupported", "Queued functions require an explicit replay executor", {
            operation: "offline:outbox",
          });
        }
        await options.functions(record);
        await this.database.updateOutbox(record.seq, { state: "completed", lastError: null });
        return;
      }
      default:
        throw new FourDError("validation", `Unknown outbox operation ${String(record.operation)}`);
    }
  }

  private async applyRemainingLocalEdits(
    tx: import("../database/offline-database.js").OfflineTables,
    dataClass: string,
    key: string,
  ): Promise<void> {
    const remaining = await tx.listOutbox({ states: ["pending"] });
    const later = remaining.filter((item) => item.dataClass === dataClass && item.entityKey === key);
    if (later.length === 0) return;
    let entity = await tx.getEntity(dataClass, key);
    if (!entity) return;
    let wire = { ...entity.wire };
    for (const item of later) {
      if (item.operation === "update") wire = { ...wire, ...item.payload };
      if (item.operation === "delete") {
        await tx.putEntity(dataClass, wire, { dirty: true, deleted: true, force: true });
        return;
      }
    }
    await tx.putEntity(dataClass, wire, { dirty: true, deleted: false, force: true });
  }

  private async recordConflict(
    record: OutboxRecord,
    error: unknown,
    dataClass: DataClass<object>,
  ): Promise<void> {
    const conflictError = error as import("@miyako/4d-core").FourDConflictError;
    const cached = record.entityKey ? await this.database.getEntity(record.dataClass, record.entityKey) : null;
    const local = cached ? stripProtocolMeta(cached.wire) : { ...record.payload };
    const base = stripProtocolMeta(conflictError.base as Record<string, unknown> | null);
    const server = conflictError.server
      ? stripProtocolMeta(conflictError.server as Record<string, unknown> | null)
      : null;
    const conflict: FourDConflict<unknown> = {
      entityKey: record.entityKey ?? "",
      base: conflictError.base !== undefined ? base : null,
      local,
      server,
      ...(record.baseStamp !== undefined ? { baseStamp: record.baseStamp } : {}),
      ...(conflictError.serverStamp !== undefined ? { serverStamp: conflictError.serverStamp } : {}),
      conflictingAttributes:
        conflictError.conflictingAttributes ??
        Object.keys(record.payload).filter((name) => !name.startsWith("__")),
    };
    const stored = await this.database.addConflict(record.dataClass, conflict, record.seq);
    await this.database.updateOutbox(record.seq, {
      state: "conflict",
      lastError: JSON.stringify({
        kind: "conflict",
        message: isFourDError(error) ? error.message : String(error),
        conflictId: stored.id,
      }),
    });
    void dataClass;
  }
}
