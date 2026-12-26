import {
  FourDError,
  isFourDError,
  type FourDConflict,
  type Selection,
} from "@miyako/4d-core";
import type { CachedEntity, OfflineDatabase, OfflineTables } from "../database/offline-database.js";

export interface SyncFetchContext {
  cursor: string | null;
  full: boolean;
  signal?: AbortSignal;
}

/**
 * Level 1 scope. `fetch` must return a selection containing the complete
 * result set for this scope (page through on the server if necessary). The
 * cursor should be a verified server timestamp or global stamp; when omitted
 * the selection's `globalStamp` is used.
 */
export interface SyncScope {
  id: string;
  dataClass: string;
  fetch(context: SyncFetchContext): Promise<Selection<object>>;
  cursor?(selection: Selection<object>): string | null | undefined;
  /** 0/undefined disables periodic full reconciliation. */
  fullReconcileIntervalMs?: number;
  signal?: AbortSignal;
}

export interface SyncScopeResult {
  id: string;
  dataClass: string;
  full: boolean;
  upserted: number;
  deleted: number;
  conflicts: number;
  cursor: string | null;
}

export interface SyncBatch {
  dataClass: string;
  upserts?: readonly Record<string, unknown>[];
  deletedKeys?: readonly (string | number)[];
  nextCursor?: string | null;
  /** When true the batch is a full snapshot and missing clean rows are deleted. */
  full?: boolean;
}

/** Level 2 explicit server pull contract (tombstones, cursor, optional full snapshot). */
export interface SyncContract {
  id: string;
  pull(cursor: string | null, options?: { signal?: AbortSignal }): Promise<SyncBatch>;
}

export interface SyncBatchResult {
  id: string;
  upserted: number;
  deleted: number;
  conflicts: number;
  cursor: string | null;
}

function wireStamp(wire: Record<string, unknown>): number | undefined {
  return typeof wire.__STAMP === "number" && Number.isFinite(wire.__STAMP) ? wire.__STAMP : undefined;
}

function differingAttributes(local: Record<string, unknown>, server: Record<string, unknown>): string[] {
  const names = new Set([...Object.keys(local), ...Object.keys(server)]);
  return [...names].filter((name) => {
    if (name.startsWith("__")) return false;
    return JSON.stringify(local[name]) !== JSON.stringify(server[name]);
  });
}

/**
 * Best-effort sync engine. It never advances a cursor before all upserts,
 * deletions and cursor state have committed together. It does not infer
 * server support for timestamps; scopes own that contract and can fall back to
 * a full reconciliation.
 */
export class OfflineSync {
  constructor(private readonly database: OfflineDatabase) {}

  async pullScopes(scopes: readonly SyncScope[], options: { forceFull?: boolean; now?: number } = {}): Promise<SyncScopeResult[]> {
    const results: SyncScopeResult[] = [];
    for (const scope of scopes) results.push(await this.pullScope(scope, options));
    return results;
  }

  async pullScope(scope: SyncScope, options: { forceFull?: boolean; now?: number } = {}): Promise<SyncScopeResult> {
    const state = await this.database.getSyncState(scope.id);
    const now = options.now ?? Date.now();
    const interval = scope.fullReconcileIntervalMs ?? 0;
    const full =
      options.forceFull === true ||
      !state ||
      (interval > 0 && state.lastSyncAt !== undefined && now - state.lastSyncAt >= interval);
    let selection: Selection<object>;
    try {
      selection = await scope.fetch({
        cursor: state?.cursor ?? null,
        full,
        ...(scope.signal ? { signal: scope.signal } : {}),
      });
    } catch (error) {
      throw this.wrapScopeFailure(scope.id, error);
    }
    const wires: Record<string, unknown>[] = [];
    for await (const entity of selection) wires.push(entity.toWire());
    const cursor = scope.cursor ? scope.cursor(selection) : (selection.globalStamp !== undefined ? String(selection.globalStamp) : null);
    const nextCursor = cursor === undefined ? (state?.cursor ?? null) : cursor;
    const applied = await this.applySnapshot(scope.id, scope.dataClass, wires, { cursor: nextCursor, full });
    return { id: scope.id, dataClass: scope.dataClass, full, ...applied };
  }

  async applyBatch(contract: SyncContract, options: { signal?: AbortSignal } = {}): Promise<SyncBatchResult> {
    const state = await this.database.getSyncState(contract.id);
    let batch: SyncBatch;
    try {
      batch = await contract.pull(state?.cursor ?? null, options.signal ? { signal: options.signal } : {});
    } catch (error) {
      throw this.wrapScopeFailure(contract.id, error);
    }
    const full = batch.full === true;
    const wires = batch.upserts ?? [];
    let applied: { upserted: number; deleted: number; conflicts: number };
    if (full) {
      applied = await this.applySnapshot(contract.id, batch.dataClass, wires, {
        cursor: batch.nextCursor === undefined ? (state?.cursor ?? null) : batch.nextCursor,
        full: true,
        ...(batch.deletedKeys ? { deletedKeys: batch.deletedKeys } : {}),
      });
    } else {
      applied = await this.database.transaction(async (tx) => {
        const result = await this.applyWires(tx, batch.dataClass, wires);
        const deleted = batch.deletedKeys ? await this.deleteKeysIn(tx, batch.dataClass, batch.deletedKeys) : 0;
        const cursor = batch.nextCursor === undefined ? (state?.cursor ?? null) : batch.nextCursor;
        await tx.setSyncState(contract.id, cursor, Date.now());
        return { ...result, deleted };
      });
    }
    return {
      id: contract.id,
      ...applied,
      cursor: batch.nextCursor === undefined ? (state?.cursor ?? null) : batch.nextCursor,
    };
  }

  private async deleteKeysIn(
    tx: OfflineTables,
    dataClass: string,
    keys: readonly (string | number)[],
  ): Promise<number> {
    let count = 0;
    for (const key of keys) {
      const existing = await tx.getEntity(dataClass, key);
      if (!existing || existing.dirty) continue;
      await tx.removeEntity(dataClass, key);
      count += 1;
    }
    return count;
  }

  private async applySnapshot(
    scopeId: string,
    dataClass: string,
    wires: readonly Record<string, unknown>[],
    options: { cursor: string | null; full: boolean; deletedKeys?: readonly (string | number)[] },
  ): Promise<{ upserted: number; deleted: number; conflicts: number; cursor: string | null }> {
    return this.database.transaction(async (tx) => {
      const result = await this.applyWires(tx, dataClass, wires);
      let deleted = 0;
      if (options.full) {
        const incoming = new Set(
          wires
            .map((wire) => wire.__KEY)
            .filter((key): key is string | number => key !== undefined && key !== null)
            .map(String),
        );
        for (const existing of await tx.listEntities(dataClass)) {
          if (existing.dirty) continue;
          if (!incoming.has(existing.key)) {
            await tx.putEntity(dataClass, existing.wire, { force: true, dirty: false, deleted: true });
            deleted += 1;
          }
        }
      }
      if (options.deletedKeys) {
        deleted += await this.deleteKeysIn(tx, dataClass, options.deletedKeys);
      }
      await tx.setSyncState(scopeId, options.cursor, Date.now());
      return { ...result, deleted, cursor: options.cursor };
    });
  }

  private async applyWires(
    tx: OfflineTables,
    dataClass: string,
    wires: readonly Record<string, unknown>[],
  ): Promise<{ upserted: number; conflicts: number }> {
    let upserted = 0;
    let conflicts = 0;
    for (const wire of wires) {
      const keyValue = wire.__KEY;
      if (keyValue === undefined || keyValue === null || keyValue === "") {
        throw new FourDError("validation", `Sync upsert for ${dataClass} is missing __KEY`, { operation: "offline:sync" });
      }
      const key = String(keyValue);
      const existing = await tx.getEntity(dataClass, key);
      if (existing?.dirty) {
        const localStamp = existing.stamp;
        const incomingStamp = wireStamp(wire);
        if (incomingStamp !== undefined && localStamp !== undefined && incomingStamp !== localStamp) {
          const conflict: FourDConflict<unknown> = {
            entityKey: key,
            base: null,
            local: stripMeta(existing.wire),
            server: stripMeta(wire),
            ...(localStamp !== undefined ? { baseStamp: localStamp } : {}),
            ...(incomingStamp !== undefined ? { serverStamp: incomingStamp } : {}),
            conflictingAttributes: differingAttributes(existing.wire, wire),
          };
          const previous = await tx.listConflicts(dataClass);
          const duplicate = previous.some(
            (item) => item.entityKey === key && item.serverStamp === incomingStamp && item.local !== undefined,
          );
          if (!duplicate) {
            await tx.addConflict(dataClass, conflict);
            conflicts += 1;
          }
          continue;
        }
      }
      const result = await tx.putEntity(dataClass, wire, { force: true, dirty: false });
      if (result.written) upserted += 1;
    }
    return { upserted, conflicts };
  }

  private wrapScopeFailure(scopeId: string, error: unknown): FourDError {
    if (isFourDError(error)) return error;
    return new FourDError("network", `Sync scope ${scopeId} failed: ${error instanceof Error ? error.message : String(error)}`, {
      operation: `offline:sync:${scopeId}`,
      cause: error,
    });
  }
}

function stripMeta(wire: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(wire)) {
    if (!name.startsWith("__")) result[name] = value;
  }
  return result;
}
