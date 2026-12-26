import type { CatalogClient } from "../catalog/catalog.js";
import type { CoreRequester } from "../client/requester.js";
import { FourDConflictError, FourDError, isFourDError } from "../errors/errors.js";
import { FourDEntitySet } from "../entity-set/entity-set.js";
import { FourDEntity, type EntityPersistence, type WireEntity } from "../entity/entity.js";
import { FunctionInvoker } from "../functions/functions.js";
import { FourDQueryBuilder } from "../query/query-builder.js";
import { FourDSelection } from "../selection/selection.js";
import { isDeferredReference, toWireValue } from "../serialization/index.js";
import type {
  DataClass,
  Entity,
  EntitySet,
  FourDKey,
  MutationOptions,
  QueryBuilder,
  QueryOptions,
  Selection,
} from "../types.js";
import { parseEntityWire, parseSelectionWire, unwrapResult, type ParsedSelection } from "./parse.js";

function validateInteger(value: number | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value < 0) {
    throw new FourDError("validation", `${name} must be a non-negative integer`);
  }
  return value;
}

function conflictAttributes(base: Record<string, unknown>, local: Record<string, unknown>, server: Record<string, unknown> | null): string[] {
  if (!server) return Object.keys(local);
  const names = new Set([...Object.keys(local), ...Object.keys(server)]);
  return [...names].filter((name) => name in local && name in server && JSON.stringify(local[name]) !== JSON.stringify(server[name]));
}

function serverEntityFromError(error: FourDError): Record<string, unknown> | null {
  const body = error.responseBody;
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  if (record.__KEY !== undefined) return record;
  if (record.result && typeof record.result === "object" && (record.result as Record<string, unknown>).__KEY !== undefined) {
    return record.result as Record<string, unknown>;
  }
  return null;
}

/** DataClass with typed CRUD, entity persistence and paging over 4D REST. */
export class FourDDataClass<T extends object> implements DataClass<T> {
  readonly name: string;
  readonly functions: FunctionInvoker;

  constructor(
    name: string,
    private readonly requester: CoreRequester,
    private readonly catalog?: CatalogClient,
  ) {
    if (!name || typeof name !== "string") throw new FourDError("validation", "DataClass name is required");
    this.name = name;
    this.functions = new FunctionInvoker(requester);
  }

  private readOnlyAttributes(): ReadonlySet<string> {
    return this.catalog?.readOnlyAttributes(this.name) ?? new Set<string>();
  }

  private params(options: QueryOptions, overrides: Record<string, string | number | boolean> = {}) {
    const max = this.requester.resolved.maxPageSize;
    const top = validateInteger(options.top, "top") ?? this.requester.resolved.defaultPageSize;
    if (top > max) throw new FourDError("validation", `top exceeds maxPageSize (${max})`);
    const skip = validateInteger(options.skip, "skip");
    const limit = validateInteger(options.limit, "limit");
    const params: Record<string, string | number | boolean | undefined> = {
      ...(options.extra ?? {}),
    };
    if (options.filter !== undefined) {
      if (typeof options.filter !== "string") throw new FourDError("validation", "filter must be a string");
      params.$filter = options.filter;
      if (options.params && options.params.length > 0) {
        params.$params = JSON.stringify(toWireValue(options.params));
      }
    } else if (options.params && options.params.length > 0) {
      throw new FourDError("validation", "Query params require a filter expression");
    }
    if (options.orderBy !== undefined) params.$orderby = options.orderBy;
    if (options.attributes?.length) params.$attributes = options.attributes.join(",");
    if (options.expand?.length) params.$expand = options.expand.join(",");
    if (options.compute?.length) params.$compute = options.compute.join(",");
    if (options.distinct !== undefined) params.$distinct = options.distinct;
    params.$top = top;
    if (skip !== undefined) params.$skip = skip;
    if (limit !== undefined) params.$limit = limit;
    if (options.timeoutSeconds !== undefined) params.$timeout = options.timeoutSeconds;
    if (options.asArray !== undefined) params.$asArray = options.asArray;
    for (const [key, value] of Object.entries(overrides)) params[key] = value;
    return params;
  }

  private entityFromWire(wire: Record<string, unknown>, options: { dirty?: boolean; newEntity?: boolean } = {}): Entity<T> {
    const persistence: EntityPersistence<T> = {
      dataClass: this.name,
      readOnlyAttributes: this.readOnlyAttributes(),
      save: async (entity, mutationOptions) => {
        if (entity.isNew) {
          return this.createWire(entity.toJSON() as Partial<T>, mutationOptions);
        }
        const stamp = entity.stamp;
        if (typeof stamp !== "number") {
          throw new FourDError("validation", `Entity ${entity.key} has no stamp and cannot be updated safely`);
        }
        try {
          return await this.updateWire(entity.key, stamp, entity.dirtyPayload() as Partial<T>, mutationOptions);
        } catch (error) {
          if (isFourDError(error) && error.kind === "conflict") {
            const server = serverEntityFromError(error);
            const local = entity.toJSON() as Record<string, unknown>;
            const base = entity.baseValues() as Record<string, unknown>;
            throw new FourDConflictError(error.message, {
              status: error.status,
              serverCode: error.serverCode,
              serverMessage: error.serverMessage,
              responseBody: error.responseBody,
              requestId: error.requestId,
              base,
              local,
              server,
              baseStamp: stamp,
              serverStamp: typeof server?.__STAMP === "number" ? server.__STAMP : undefined,
              conflictingAttributes: conflictAttributes(base, local, server),
              cause: error,
            });
          }
          throw error;
        }
      },
      reload: async (entity, reloadOptions) => {
        const response = await this.requestEntity("GET", this.requester.uri.entity(this.name, entity.key), {
          signal: reloadOptions?.signal,
          operation: `reload:${this.name}:${entity.key}`,
        });
        return parseEntityWire(response, `reload:${this.name}:${entity.key}`) as WireEntity;
      },
      delete: async (entity, mutationOptions) => {
        if (entity.isNew) throw new FourDError("validation", "Cannot delete an entity that has not been saved");
        await this.delete(entity.key, mutationOptions);
      },
      call: async <R>(entity: FourDEntity<T>, name: string, args: readonly unknown[]) => this.callOn<R>(entity.key, name, ...args),
      relation: async (entity, name, relationOptions) => this.fetchRelation(entity, name, relationOptions),
    };
    return new FourDEntity<T>(wire as WireEntity, persistence, options).asEntity();
  }

  private async requestEntity(method: "GET" | "POST", url: string, options: Parameters<CoreRequester["request"]>[2] = {}): Promise<unknown> {
    const response = await this.requester.request<unknown>(method, url, options);
    return response.data;
  }

  private selectionFromParsed(parsed: ParsedSelection, options: QueryOptions): FourDSelection<T> {
    const entities = parsed.wires.map((wire) => this.entityFromWire(wire));
    const entitySetId = parsed.entitySetId;
    return new FourDSelection<T>({
      entities,
      count: parsed.count,
      sent: parsed.sent,
      first: parsed.first,
      entityModel: parsed.entityModel,
      globalStamp: parsed.globalStamp,
      entitySetId,
      raw: parsed.raw,
      pageSize: options.top,
      refresh: async () => this.list({ ...options, signal: undefined }),
      fetchPage: async (skip, top) => {
        if (entitySetId) {
          const url = this.requester.uri.withQuery(
            this.requester.uri.entitySet(this.name, this.setKey(entitySetId)),
            { $top: top, $skip: skip },
          );
          const response = await this.requester.request<unknown>("GET", url, {
            operation: `queryNext:${this.name}`,
          });
          return this.selectionFromParsed(parseSelectionWire(response.data, skip, `queryNext:${this.name}`), { ...options, skip, top });
        }
        return this.list({ ...options, skip, top });
      },
      call: entitySetId
        ? <R>(name: string, args: readonly unknown[]) => this.functions.selection<R>(this.name, this.setKey(entitySetId), name, args)
        : undefined,
    });
  }

  private setKey(id: string): string {
    const marker = "$entityset/";
    const index = id.indexOf(marker);
    return index >= 0 ? id.slice(index + marker.length) : id;
  }

  private parseSelection(raw: unknown, fallbackFirst: number, options: QueryOptions): Selection<T> {
    return this.selectionFromParsed(parseSelectionWire(raw, fallbackFirst, `query:${this.name}`), options);
  }

  query(): QueryBuilder<T> {
    return new FourDQueryBuilder<T>({}, (options) => this.list(options));
  }

  async list(options: QueryOptions = {}): Promise<Selection<T>> {
    const url = this.requester.uri.withQuery(this.requester.uri.dataClass(this.name), this.params(options));
    const response = await this.requester.request<unknown>("GET", url, {
      signal: options.signal,
      operation: `query:${this.name}`,
    });
    return this.parseSelection(response.data, options.skip ?? 0, options);
  }

  async get(key: FourDKey, options: Pick<QueryOptions, "attributes" | "expand" | "signal"> = {}): Promise<Entity<T>> {
    const params: Record<string, string | number | boolean | undefined> = {};
    if (options.attributes?.length) params.$attributes = options.attributes.join(",");
    if (options.expand?.length) params.$expand = options.expand.join(",");
    const url = this.requester.uri.withQuery(this.requester.uri.entity(this.name, key), params);
    const response = await this.requester.request<unknown>("GET", url, {
      signal: options.signal,
      operation: `get:${this.name}:${key}`,
    });
    return this.entityFromWire(parseEntityWire(response.data, `get:${this.name}:${key}`));
  }

  private async createWire(values: Partial<T>, options: MutationOptions = {}): Promise<WireEntity> {
    const body: Record<string, unknown> = { ...(values as Record<string, unknown>) };
    delete body.__KEY;
    delete body.__STAMP;
    delete body.__TIMESTAMP;
    delete body.__ENTITYMODEL;
    const url = this.requester.uri.withQuery(this.requester.uri.dataClass(this.name), { $method: "update" });
    const response = await this.requester.request<unknown>("POST", url, {
      body,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      operation: `create:${this.name}`,
      idempotencyKey: options.idempotencyKey,
    });
    return parseEntityWire(response.data, `create:${this.name}`) as WireEntity;
  }

  async create(values: Partial<T>, options: MutationOptions = {}): Promise<Entity<T>> {
    return this.entityFromWire(await this.createWire(values, options));
  }

  hydrate(wires: readonly Record<string, unknown>[]): Entity<T>[] {
    return wires.map((wire) => this.entityFromWire(wire));
  }

  private async updateWire(
    key: FourDKey,
    stamp: number,
    changes: Partial<T>,
    options: MutationOptions = {},
  ): Promise<WireEntity> {
    if (typeof stamp !== "number") {
      throw new FourDError("validation", "Update requires a numeric __STAMP to guard against stale writes");
    }
    if (key === undefined || key === null || key === "") {
      throw new FourDError("validation", "Update requires __KEY");
    }
    const body: Record<string, unknown> = {
      ...(changes as Record<string, unknown>),
      __KEY: String(key),
      __STAMP: stamp,
    };
    delete body.__ENTITYMODEL;
    delete body.__TIMESTAMP;
    const url = this.requester.uri.withQuery(this.requester.uri.dataClass(this.name), { $method: "update" });
    const response = await this.requester.request<unknown>("POST", url, {
      body,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      operation: `update:${this.name}:${key}`,
      idempotencyKey: options.idempotencyKey,
    });
    let wire: WireEntity;
    try {
      wire = parseEntityWire(response.data, `update:${this.name}:${key}`) as WireEntity;
    } catch (error) {
      throw new FourDError("protocol", "A successful update response did not include the updated entity", {
        operation: `update:${this.name}:${key}`,
        responseBody: response.data,
        cause: error,
      });
    }
    return wire;
  }

  async update(
    entity: { readonly __KEY: FourDKey; readonly __STAMP?: number },
    changes: Partial<T>,
    options: MutationOptions = {},
  ): Promise<Entity<T>> {
    if (!entity || entity.__KEY === undefined || entity.__KEY === null) {
      throw new FourDError("validation", "Update requires __KEY");
    }
    if (typeof entity.__STAMP !== "number") {
      throw new FourDError("validation", "Update requires a numeric __STAMP");
    }
    const wire = await this.updateWire(entity.__KEY, entity.__STAMP, changes, options);
    return this.entityFromWire(wire);
  }

  async saveMany(
    rows: readonly (Partial<T> & { __KEY?: FourDKey; __STAMP?: number })[],
    options: MutationOptions & { atomic?: boolean } = {},
  ): Promise<Entity<T>> {
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new FourDError("validation", "saveMany requires a non-empty array of rows");
    }
    const body = rows.map((row) => {
      const copy: Record<string, unknown> = { ...(row as Record<string, unknown>) };
      if (copy.__KEY !== undefined) copy.__KEY = String(copy.__KEY);
      return copy;
    });
    const query: Record<string, string | number | boolean> = { $method: "update" };
    if (options.atomic === true) query.$atomic = true;
    const url = this.requester.uri.withQuery(this.requester.uri.dataClass(this.name), query);
    const response = await this.requester.request<unknown>("POST", url, {
      body,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      operation: `saveMany:${this.name}`,
      idempotencyKey: options.idempotencyKey,
    });
    // 4D processes all rows but returns only the final saved entity.
    return this.entityFromWire(parseEntityWire(response.data, `saveMany:${this.name}`));
  }

  async delete(key: FourDKey, options: MutationOptions = {}): Promise<void> {
    const url = this.requester.uri.withQuery(this.requester.uri.entity(this.name, key), { $method: "delete" });
    await this.requester.request("POST", url, {
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      operation: `delete:${this.name}:${key}`,
    });
  }

  async deleteWhere(
    filter: string,
    params: readonly unknown[] = [],
    options: MutationOptions = {},
  ): Promise<void> {
    if (!filter) throw new FourDError("validation", "deleteWhere requires a filter");
    for (let guard = 0; guard < 1000; guard += 1) {
      const selection = await this.list({
        filter,
        params,
        top: this.requester.resolved.maxPageSize,
        signal: options.signal,
      });
      if (selection.entities.length === 0) return;
      for (const entity of selection.entities) await this.delete(entity.__KEY, options);
    }
    throw new FourDError("protocol", "deleteWhere did not converge");
  }

  call<R = unknown>(name: string, ...args: unknown[]): Promise<R> {
    return this.functions.dataClass<R>(this.name, name, args);
  }

  callOn<R = unknown>(key: FourDKey, name: string, ...args: unknown[]): Promise<R> {
    return this.functions.entity<R>(this.name, key, name, args);
  }

  async openEntitySet(options: QueryOptions & { ttlSeconds?: number } = {}): Promise<EntitySet<T>> {
    const overrides: Record<string, string | number | boolean> = { $method: "entityset" };
    if (options.ttlSeconds !== undefined) {
      if (!Number.isFinite(options.ttlSeconds) || options.ttlSeconds <= 0) {
        throw new FourDError("validation", "ttlSeconds must be a positive number");
      }
      overrides.$entitysetTimeOut = options.ttlSeconds;
    }
    const params = this.params(options, overrides);
    const url = this.requester.uri.withQuery(this.requester.uri.dataClass(this.name), params);
    const response = await this.requester.request<unknown>("GET", url, {
      signal: options.signal,
      operation: `openEntitySet:${this.name}`,
    });
    const parsed = parseSelectionWire(response.data, options.skip ?? 0, `openEntitySet:${this.name}`);
    if (!parsed.entitySetId) {
      throw new FourDError("protocol", "Server did not return an entity-set identifier", {
        responseBody: response.data,
        operation: `openEntitySet:${this.name}`,
      });
    }
    const id = parsed.entitySetId;
    const setParams: QueryOptions = { ...options, top: options.top };
    return new FourDEntitySet<T>({
      id,
      dataClass: this.name,
      requester: this.requester,
      ...(options.ttlSeconds !== undefined ? { expiresAt: Date.now() + options.ttlSeconds * 1000 } : {}),
      pageSize: options.top,
      selectionFactory: (raw, fallbackFirst) => {
        const next = parseSelectionWire(raw, fallbackFirst, `entitySetPage:${this.name}`);
        return this.selectionFromParsed({ ...next, entitySetId: next.entitySetId ?? id }, setParams);
      },
    });
  }

  private async fetchRelation<R>(entity: FourDEntity<T>, name: string, options?: QueryOptions): Promise<R> {
    const deferred = entity.getAttribute?.(name);
    const candidate = deferred;
    if (!isDeferredReference(candidate)) throw new FourDError("validation", `Attribute "${name}" is not a deferred relation`);
    const url = this.requester.uri.resolveRestUri(candidate.__deferred.uri);
    const response = await this.requester.request<unknown>("GET", url, {
      signal: options?.signal,
      operation: `relation:${this.name}:${name}`,
    });
    const body = response.data;
    if (Array.isArray(body) || (body && typeof body === "object" && ("data" in (body as Record<string, unknown>) || "__ENTITYSET" in (body as Record<string, unknown>)))) {
      return this.parseSelection(body, 0, { ...(options ?? {}), filter: undefined, params: undefined }) as unknown as R;
    }
    return this.entityFromWire(parseEntityWire(body, `relation:${this.name}:${name}`)) as unknown as R;
  }
}
