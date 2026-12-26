import { FourDValidationError } from "../errors/errors.js";
import type { Entity, FourDEntityMeta as EntityMeta, MutationOptions, QueryOptions } from "../types.js";
import { cloneValue, toWireValue } from "../serialization/index.js";
import { isDeferredReference } from "../serialization/index.js";

export type WireEntity = Record<string, unknown> & {
  __KEY?: string | number;
  __STAMP?: number;
  __TIMESTAMP?: string;
  __ENTITYMODEL?: string;
  __URI?: string;
  __STATUS?: unknown;
};

export interface EntityPersistence<T extends object> {
  readonly dataClass: string;
  readonly readOnlyAttributes: ReadonlySet<string>;
  save(entity: FourDEntity<T>, options?: MutationOptions): Promise<WireEntity | null>;
  reload(entity: FourDEntity<T>, options?: { signal?: AbortSignal }): Promise<WireEntity>;
  delete(entity: FourDEntity<T>, options?: MutationOptions): Promise<void>;
  call<R>(entity: FourDEntity<T>, name: string, args: readonly unknown[]): Promise<R>;
  relation<R>(entity: FourDEntity<T>, name: string, options?: QueryOptions): Promise<R>;
}

function protocolMeta(wire: WireEntity, allowMissing = false): EntityMeta {
  const key = wire.__KEY;
  if (key === undefined || key === null || key === "") {
    if (!allowMissing) throw new FourDValidationError("An entity response is missing __KEY");
    const meta: EntityMeta = { __KEY: "" };
    if (typeof wire.__STAMP === "number") meta.__STAMP = wire.__STAMP;
    return meta;
  }
  const meta: EntityMeta = { __KEY: String(key) };
  if (typeof wire.__STAMP === "number") meta.__STAMP = wire.__STAMP;
  if (typeof wire.__TIMESTAMP === "string") meta.__TIMESTAMP = wire.__TIMESTAMP;
  if (typeof wire.__ENTITYMODEL === "string") meta.__ENTITYMODEL = wire.__ENTITYMODEL;
  if (typeof wire.__URI === "string") meta.__URI = wire.__URI;
  if (wire.__STATUS !== undefined) meta.__STATUS = wire.__STATUS;
  return meta;
}

function userAttributes(wire: Record<string, unknown>): Record<string, unknown> {
  const attrs: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(wire)) {
    if (key.startsWith("__")) continue;
    attrs[key] = value;
  }
  return attrs;
}

/**
 * Entity with explicit protocol metadata and shallow dirty tracking.
 *
 * User attributes are accessed directly on a Proxy (`employee.firstName`), while
 * `toJSON()` never emits `__KEY`, `__STAMP` or other protocol bookkeeping.
 */
export class FourDEntity<T extends object> {
  private attributes: Record<string, unknown>;
  private original: Record<string, unknown>;
  private meta: EntityMeta;
  private dirtySet = new Set<string>();
  private proxy!: Entity<T>;

  constructor(
    wire: WireEntity,
    private readonly persistence: EntityPersistence<T>,
    options: { dirty?: boolean; newEntity?: boolean } = {},
  ) {
    this.meta = protocolMeta(wire, options.newEntity === true);
    this.attributes = userAttributes(wire);
    this.original = cloneValue(this.attributes);
    if (options.dirty) {
      this.dirtySet = new Set(Object.keys(this.attributes));
    }
    this.proxy = this.createProxy();
  }

  /** The proxy is the public entity value; all callers receive this object. */
  asEntity(): Entity<T> {
    return this.proxy;
  }

  get __KEY(): string {
    return this.meta.__KEY;
  }

  get __STAMP(): number | undefined {
    return this.meta.__STAMP;
  }

  get __TIMESTAMP(): string | undefined {
    return this.meta.__TIMESTAMP;
  }

  get __ENTITYMODEL(): string | undefined {
    return this.meta.__ENTITYMODEL;
  }

  get __URI(): string | undefined {
    return this.meta.__URI;
  }

  get __STATUS(): unknown {
    return this.meta.__STATUS;
  }

  get key(): string {
    return this.meta.__KEY;
  }

  get stamp(): number | undefined {
    return this.meta.__STAMP;
  }

  get dataClass(): string {
    return this.persistence.dataClass;
  }

  get isNew(): boolean {
    return this.meta.__KEY === "";
  }

  /** Immutable view of the last server-confirmed attributes. */
  baseValues(): T {
    return cloneValue(this.original) as T;
  }

  /**
   * Changes to send on save. Deleted attributes become null because 4D
   * distinguishes absent fields from explicit null.
   */
  dirtyPayload(): Record<string, unknown> {
    const payload: Record<string, unknown> = {};
    for (const name of this.dirtySet) {
      payload[name] = name in this.attributes ? this.attributes[name] : null;
    }
    return payload;
  }

  get dirtyAttributes(): readonly string[] {
    return [...this.dirtySet];
  }

  /** Attributes controlled by the server. 4D identifiers are case-sensitive. */
  readonlyAttributes(): ReadonlySet<string> {
    return new Set([
      ...this.persistence.readOnlyAttributes,
      ...Object.keys(this.attributes).filter((name) =>
        this.persistence.readOnlyAttributes.has(name) ||
        name === "__KEY" || name === "__STAMP" || name === "__TIMESTAMP",
      ),
    ]);
  }

  isDirty(name?: string): boolean {
    if (name === undefined) return this.dirtySet.size > 0;
    return this.dirtySet.has(name);
  }

  markDirty(name?: string): void {
    if (name === undefined) {
      for (const key of Object.keys(this.attributes)) this.dirtySet.add(key);
      return;
    }
    if (!(name in this.attributes)) {
      throw new FourDValidationError(`Entity has no attribute "${name}"`);
    }
    this.dirtySet.add(name);
  }

  getAttribute(name: string): unknown {
    return this.attributes[name];
  }

  /** Merge a server wire representation and refresh metadata. */
  applyWire(wire: WireEntity, mode: "merge" | "replace" = "merge"): Entity<T> {
    const nextMeta = protocolMeta(wire);
    const incoming = userAttributes(wire);
    this.meta = { ...this.meta, ...nextMeta };
    if (mode === "replace") {
      this.attributes = incoming;
      this.dirtySet.clear();
    } else {
      for (const [key, value] of Object.entries(incoming)) {
        this.attributes[key] = value;
        this.dirtySet.delete(key);
      }
    }
    this.original = cloneValue(this.attributes);
    return this.proxy;
  }

  /** Refresh metadata only when a write response has no full entity body. */
  updateMeta(meta: Partial<EntityMeta>): void {
    this.meta = { ...this.meta, ...meta, __KEY: String(meta.__KEY ?? this.meta.__KEY) };
    this.original = cloneValue(this.attributes);
    this.dirtySet.clear();
  }

  private createProxy(): Entity<T> {
    const target = this;
    const isInternal = (property: string | symbol): boolean =>
      typeof property === "symbol" || property in target;
    return new Proxy(target, {
      get(obj, property, receiver) {
        if (typeof property === "string" && !isInternal(property)) {
          if (property in obj.attributes) return obj.attributes[property];
        }
        return Reflect.get(obj, property, receiver);
      },
      set(obj, property, value) {
        if (typeof property !== "string" || isInternal(property)) {
          if (property === "items" || property === "length") {
            throw new FourDValidationError("Entity protocol properties are read-only");
          }
          return Reflect.set(obj, property, value);
        }
        if (obj.persistence.readOnlyAttributes.has(property)) {
          throw new FourDValidationError(`Attribute "${property}" is read-only according to catalog metadata`);
        }
        const previous = obj.attributes[property];
        if (Object.is(previous, value)) return true;
        obj.attributes[property] = value;
        if (Object.is(obj.original[property], value)) obj.dirtySet.delete(property);
        else obj.dirtySet.add(property);
        return true;
      },
      deleteProperty(obj, property) {
        if (typeof property !== "string" || isInternal(property)) return false;
        if (obj.persistence.readOnlyAttributes.has(property)) {
          throw new FourDValidationError(`Attribute "${property}" is read-only`);
        }
        delete obj.attributes[property];
        if (property in obj.original) {
          obj.dirtySet.add(property);
        } else {
          obj.dirtySet.delete(property);
        }
        return true;
      },
      has(obj, property) {
        if (typeof property === "string" && property in obj.attributes) return true;
        return Reflect.has(obj, property);
      },
      ownKeys(obj) {
        return Reflect.ownKeys(obj.attributes);
      },
      getOwnPropertyDescriptor(obj, property) {
        if (typeof property === "string" && property in obj.attributes) {
          return { enumerable: true, configurable: true, writable: true, value: obj.attributes[property] };
        }
        return Reflect.getOwnPropertyDescriptor(obj, property);
      },
    }) as unknown as Entity<T>;
  }

  toJSON(): T {
    return cloneValue(this.attributes) as T;
  }

  toWire(): Record<string, unknown> {
    const output: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(this.attributes)) {
      if (value === undefined) continue;
      output[key] = toWireValue(value);
    }
    output.__KEY = this.meta.__KEY;
    if (this.meta.__STAMP !== undefined) output.__STAMP = this.meta.__STAMP;
    return output;
  }

  async save(options?: MutationOptions): Promise<Entity<T>> {
    const response = await this.persistence.save(this, options);
    if (response === null) {
      // A successful write with an empty body still clears dirty attributes;
      // the server's stamp is only updated when it is supplied.
      this.original = cloneValue(this.attributes);
      this.dirtySet.clear();
    } else {
      this.applyWire(response, "merge");
    }
    return this.proxy;
  }

  async reload(options?: { signal?: AbortSignal }): Promise<Entity<T>> {
    const wire = await this.persistence.reload(this, options);
    return this.applyWire(wire, "replace");
  }

  async delete(options?: MutationOptions): Promise<void> {
    return this.persistence.delete(this, options);
  }

  async call<R = unknown>(name: string, ...args: unknown[]): Promise<R> {
    if (!name) throw new FourDValidationError("Function name is required");
    return this.persistence.call(this, name, args);
  }

  async fetchRelation<R = unknown>(name: string, options?: QueryOptions): Promise<R> {
    if (typeof name !== "string" || !name) throw new FourDValidationError("Relation name is required");
    const deferred = this.attributes[name];
    if (!deferred) throw new FourDValidationError(`Entity has no relation attribute "${name}"`);
    if (!isDeferredReference(deferred)) {
      return deferred as R;
    }
    return this.persistence.relation(this, name, options);
  }
}
