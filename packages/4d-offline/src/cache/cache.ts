import {
  FourDError,
  FourDOfflineError,
  FourDSelection,
  isFourDError,
  type DataClass,
  type Entity,
  type FourDKey,
  type QueryOptions,
  type Selection,
} from "@miyako/4d-core";
import type { OfflineDatabase, SelectionSnapshot } from "../database/offline-database.js";

export type CachePolicy = "networkFirst" | "cacheFirst" | "cacheOnly" | "staleWhileRevalidate";

export interface CacheReadOptions {
  policy?: CachePolicy;
  /** Override the deterministic query key (for example a route name). */
  key?: string;
  /** A cache entry is considered stale after this duration. */
  maxAgeMs?: number;
  onRevalidate?: (selection: Selection<object>) => void;
  onBackgroundError?: (error: unknown) => void;
}

export interface OfflineCacheDefaults {
  listPolicy?: CachePolicy;
  detailPolicy?: CachePolicy;
}

export interface RevalidationResult<T extends object> {
  ok: boolean;
  selection?: Selection<T>;
  error?: unknown;
}

export interface OfflineSelection<T extends object> extends Selection<T> {
  readonly source: "cache" | "network";
  readonly stale: boolean;
  readonly revalidating?: Promise<RevalidationResult<T>>;
}

/** FNV-style deterministic hash over a canonical JSON representation. */
export function hashQuery(value: unknown): string {
  function canonical(input: unknown): string {
    if (input === null || typeof input !== "object") return JSON.stringify(input) ?? "null";
    if (Array.isArray(input)) return `[${input.map(canonical).join(",")}]`;
    const keys = Object.keys(input as Record<string, unknown>)
      .filter((key) => (input as Record<string, unknown>)[key] !== undefined && (input as Record<string, unknown>)[key] !== "signal")
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical((input as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  const text = canonical(value);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function queryCacheKey(dataClass: string, options: QueryOptions = {}, override?: string): string {
  if (override) return override;
  const { signal: _signal, ...stable } = options;
  return `query:${dataClass}:${hashQuery(stable)}`;
}

function isStale(snapshot: SelectionSnapshot, maxAgeMs: number | undefined, now: number): boolean {
  if (maxAgeMs === undefined || !Number.isFinite(maxAgeMs)) return false;
  return now - (snapshot.fetchedAt ?? 0) > maxAgeMs;
}

function canFallback(error: unknown): boolean {
  if (!isFourDError(error)) return false;
  if (error.kind === "network" || error.kind === "timeout" || error.kind === "offline") return true;
  return error.kind === "http" && (error.status ?? 0) >= 500;
}

function attachResult<T extends object>(
  selection: Selection<T>,
  source: "cache" | "network",
  stale: boolean,
  revalidating?: Promise<RevalidationResult<T>>,
): OfflineSelection<T> {
  Object.defineProperty(selection, "source", { value: source, enumerable: true, configurable: true });
  Object.defineProperty(selection, "stale", { value: stale, enumerable: true, configurable: true });
  if (revalidating) {
    Object.defineProperty(selection, "revalidating", { value: revalidating, enumerable: true, configurable: true });
  }
  return selection as OfflineSelection<T>;
}

/**
 * Read-through cache. List screens default to stale-while-revalidate; detail
 * screens default to network-first. A cache miss with cacheOnly surfaces
 * `FourDOfflineError`. No policy is allowed to silently hide a cache miss.
 */
export class OfflineCache {
  private readonly listInFlight = new Map<string, Promise<Selection<object>>>();
  private readonly getInFlight = new Map<string, Promise<Entity<object>>>();

  constructor(
    private readonly database: OfflineDatabase,
    private readonly defaults: OfflineCacheDefaults = {},
  ) {}

  async list<T extends object>(
    dataClass: DataClass<T>,
    options: QueryOptions = {},
    cache: CacheReadOptions = {},
  ): Promise<OfflineSelection<T>> {
    const policy = cache.policy ?? this.defaults.listPolicy ?? "staleWhileRevalidate";
    const key = queryCacheKey(dataClass.name, options, cache.key);
    const cached = await this.readSelection(dataClass, key, cache, policy);
    if (policy === "cacheOnly") {
      if (cached) return attachResult(cached, "cache", isStale(await this.mustSnapshot(key), cache.maxAgeMs, Date.now()));
      throw new FourDOfflineError(`No cached selection for query ${key}`, {
        operation: `cache:list:${dataClass.name}`,
      });
    }
    if (policy === "cacheFirst" && cached) {
      return attachResult(cached, "cache", isStale(await this.mustSnapshot(key), cache.maxAgeMs, Date.now()));
    }
    if (policy === "staleWhileRevalidate" && cached) {
      const revalidating = this.revalidateList(dataClass, options, key).then(
        (selection) => {
          cache.onRevalidate?.(selection as Selection<object>);
          return { ok: true, selection };
        },
        (error: unknown) => {
          cache.onBackgroundError?.(error);
          return { ok: false, error };
        },
      );
      return attachResult(cached, "cache", isStale(await this.mustSnapshot(key), cache.maxAgeMs, Date.now()), revalidating);
    }
    try {
      const selection = await this.backgroundList(dataClass, options, key);
      return attachResult(selection, "network", false);
    } catch (error) {
      if ((policy === "networkFirst" || policy === "staleWhileRevalidate") && cached && canFallback(error)) {
        return attachResult(cached, "cache", true);
      }
      throw error;
    }
  }

  async get<T extends object>(
    dataClass: DataClass<T>,
    key: FourDKey,
    cache: CacheReadOptions = {},
  ): Promise<{ entity: Entity<T>; source: "cache" | "network"; stale: boolean }> {
    const policy = cache.policy ?? this.defaults.detailPolicy ?? "networkFirst";
    const cacheKey = cache.key ?? `entity:${dataClass.name}:${String(key)}`;
    const cached = await this.database.getEntity(dataClass.name, key);
    const readCached = (): Entity<T> | null => {
      if (!cached || cached.deleted) return null;
      return dataClass.hydrate([cached.wire])[0] ?? null;
    };
    if (policy === "cacheOnly") {
      const entity = readCached();
      if (!entity) {
        throw new FourDOfflineError(`No cached ${dataClass.name} with key ${String(key)}`, {
          operation: `cache:get:${dataClass.name}`,
        });
      }
      return { entity, source: "cache", stale: isStale({ keys: [], count: 1, sent: 1, first: 0, fetchedAt: cached!.updatedAt }, cache.maxAgeMs, Date.now()) };
    }
    if (policy === "cacheFirst") {
      const entity = readCached();
      if (entity) return { entity, source: "cache", stale: false };
    }
    const fetchAndCache = async (): Promise<Entity<T>> => {
      const flightKey = cacheKey;
      const running = this.getInFlight.get(flightKey);
      if (running) return running as Promise<Entity<T>>;
      const task = dataClass
        .get(key)
        .then(async (entity) => {
          await this.database.transaction(async (tx) => {
            await tx.putEntity(dataClass.name, entity.toWire(), { force: false });
            await tx.saveSelection(cacheKey, { keys: [String(key)], count: 1, sent: 1, first: 0 });
          });
          return entity;
        })
        .finally(() => this.getInFlight.delete(flightKey));
      this.getInFlight.set(flightKey, task as Promise<Entity<object>>);
      return task;
    };
    if (policy === "staleWhileRevalidate" && cached) {
      const entity = readCached()!;
      const revalidating = fetchAndCache().then(
        (selection) => {
          cache.onRevalidate?.(selection as unknown as Selection<object>);
          return { ok: true, selection: selection as unknown as Selection<object> };
        },
        (error: unknown) => {
          cache.onBackgroundError?.(error);
          return { ok: false, error };
        },
      );
      return { entity, source: "cache", stale: false };
    }
    try {
      return { entity: await fetchAndCache(), source: "network", stale: false };
    } catch (error) {
      if (policy === "networkFirst" && cached && readCached() && canFallback(error)) {
        return { entity: readCached()!, source: "cache", stale: true };
      }
      throw error;
    }
  }

  private async mustSnapshot(queryHash: string): Promise<SelectionSnapshot> {
    return (await this.database.loadSelection(queryHash)) ?? { keys: [], count: 0, sent: 0, first: 0 };
  }

  private async readSelection<T extends object>(
    dataClass: DataClass<T>,
    queryHash: string,
    cache: CacheReadOptions,
    _policy: CachePolicy,
  ): Promise<Selection<T> | null> {
    const snapshot = await this.database.loadSelection(queryHash);
    if (!snapshot) return null;
    const records = await Promise.all(snapshot.keys.map((key) => this.database.getEntity(dataClass.name, key)));
    const wires = records
      .filter((record): record is NonNullable<typeof record> => !!record && !record.deleted)
      .map((record) => record.wire);
    const entities = dataClass.hydrate(wires);
    const selection = new FourDSelection<T>({
      entities,
      count: snapshot.count,
      sent: entities.length,
      first: snapshot.first,
      ...(snapshot.entityModel ? { entityModel: snapshot.entityModel } : {}),
      ...(snapshot.globalStamp !== undefined ? { globalStamp: snapshot.globalStamp } : {}),
      raw: snapshot,
      pageSize: 1,
      refresh: () => this.list<T>(dataClass, {}, { ...cache, policy: "networkFirst", key: queryHash }),
    });
    return selection;
  }

  private backgroundList<T extends object>(
    dataClass: DataClass<T>,
    options: QueryOptions,
    key: string,
  ): Promise<Selection<T>> {
    const running = this.listInFlight.get(key);
    if (running) return running as Promise<Selection<T>>;
    const task = (async () => {
      const selection = await dataClass.list(options);
      await this.writeSelection(dataClass, key, selection);
      return selection;
    })().finally(() => this.listInFlight.delete(key));
    this.listInFlight.set(key, task as Promise<Selection<object>>);
    return task;
  }

  private revalidateList<T extends object>(
    dataClass: DataClass<T>,
    options: QueryOptions,
    key: string,
  ): Promise<Selection<T>> {
    return this.backgroundList(dataClass, options, key);
  }

  private async writeSelection<T extends object>(
    dataClass: DataClass<T>,
    key: string,
    selection: Selection<T>,
  ): Promise<void> {
    await this.database.transaction(async (tx) => {
      const keys: string[] = [];
      for (const entity of selection.entities) {
        const wire = entity.toWire();
        await tx.putEntity(dataClass.name, wire, { force: false });
        keys.push(entity.key);
      }
      await tx.saveSelection(key, {
        keys,
        count: selection.count,
        sent: selection.sent,
        first: selection.first,
        ...(selection.entityModel ? { entityModel: selection.entityModel } : {}),
        ...(selection.globalStamp !== undefined ? { globalStamp: selection.globalStamp } : {}),
      });
    });
  }
}
