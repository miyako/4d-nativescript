import type { CatalogClient } from "./catalog/catalog.js";
import type { AuthState, LoginCredentials } from "./config.js";
import type { FourDContext } from "./context/types.js";
import type { FourDTransport, FourDTransportResponse } from "./transport/types.js";

export type FourDKey = string | number;

export interface FourDEntityMeta {
  __KEY: string;
  __STAMP?: number;
  __TIMESTAMP?: string;
  __ENTITYMODEL?: string;
  __URI?: string;
  __STATUS?: unknown;
}

export interface QueryOptions {
  filter?: string;
  params?: readonly unknown[];
  orderBy?: string;
  attributes?: readonly string[];
  expand?: readonly string[];
  compute?: readonly string[];
  distinct?: boolean;
  top?: number;
  skip?: number;
  limit?: number;
  timeoutSeconds?: number;
  asArray?: boolean;
  extra?: Readonly<Record<string, string | number | boolean>>;
  signal?: AbortSignal;
}

/** Interface for fluent query builders; implementations are immutable. */
export interface QueryBuilder<T extends object> {
  filter(expression: string, params?: readonly unknown[] | unknown, ...more: unknown[]): QueryBuilder<T>;
  orderBy(expression: string): QueryBuilder<T>;
  attributes(...names: string[]): QueryBuilder<T>;
  aliases(...names: string[]): QueryBuilder<T>;
  expand(...relations: string[]): QueryBuilder<T>;
  compute(...expressions: string[]): QueryBuilder<T>;
  distinct(enabled?: boolean): QueryBuilder<T>;
  top(count: number): QueryBuilder<T>;
  skip(count: number): QueryBuilder<T>;
  limit(count: number): QueryBuilder<T>;
  timeout(seconds: number): QueryBuilder<T>;
  param(name: string, value: string | number | boolean): QueryBuilder<T>;
  fetch(signal?: AbortSignal): Promise<Selection<T>>;
  first(signal?: AbortSignal): Promise<Entity<T> | null>;
  pages(options?: { pageSize?: number }): AsyncGenerator<Selection<T>, void, undefined>;
}

export interface DataClassMetadata {
  name: string;
  uri?: string;
  dataURI?: string;
  attributes: AttributeMetadata[];
  methods?: FunctionMetadata[];
  primaryKey?: string;
  singletons?: boolean;
  [key: string]: unknown;
}

export interface AttributeMetadata {
  name: string;
  type?: string;
  kind?: string;
  readOnly?: boolean;
  calculated?: boolean;
  alias?: boolean;
  nullable?: boolean;
  required?: boolean;
  relatedDataClass?: string;
  relation?: string;
  primaryKey?: boolean;
  uri?: string;
  [key: string]: unknown;
}

export interface FunctionMetadata {
  name: string;
  parameters?: unknown[];
  returnType?: string;
  [key: string]: unknown;
}

export interface SingletonMetadata {
  name: string;
  uri?: string;
  attributes: AttributeMetadata[];
  methods?: FunctionMetadata[];
  [key: string]: unknown;
}

export interface FourDCatalog {
  uniqId?: string;
  version?: string;
  dataClasses: DataClassMetadata[];
  singletons?: SingletonMetadata[];
  raw: unknown;
  fetchedAt: number;
  hash: string;
}

export type Entity<T extends object> = T & FourDEntityMeta & {
  readonly key: string;
  readonly stamp?: number;
  readonly isNew: boolean;
  readonly dirtyAttributes: readonly string[];
  baseValues(): T;
  getAttribute(name: string): unknown;
  save(options?: MutationOptions): Promise<Entity<T>>;
  reload(options?: { signal?: AbortSignal }): Promise<Entity<T>>;
  delete(options?: MutationOptions): Promise<void>;
  call<R = unknown>(name: string, ...args: unknown[]): Promise<R>;
  fetchRelation<R = unknown>(name: string, options?: QueryOptions): Promise<R>;
  toJSON(): T;
  toWire(): Record<string, unknown>;
  isDirty(name?: string): boolean;
};

export interface Selection<T extends object> {
  readonly entities: Entity<T>[];
  readonly count: number;
  readonly sent: number;
  readonly first: number;
  readonly entityModel?: string;
  readonly globalStamp?: number;
  readonly entitySetId?: string;
  readonly raw: unknown;
  readonly length: number;
  firstEntity(): Entity<T> | undefined;
  at(index: number): Entity<T> | undefined;
  refresh(): Promise<Selection<T>>;
  fetchNextPage(): Promise<Selection<T> | null>;
  pages(): AsyncGenerator<Selection<T>, void, undefined>;
  call<R = unknown>(name: string, ...args: unknown[]): Promise<R>;
  [Symbol.asyncIterator](): AsyncGenerator<Entity<T>, void, undefined>;
}

export interface DataClass<T extends object> {
  readonly name: string;
  query(): QueryBuilder<T>;
  list(options?: QueryOptions): Promise<Selection<T>>;
  get(key: FourDKey, options?: Pick<QueryOptions, "attributes" | "expand" | "signal">): Promise<Entity<T>>;
  create(values: Partial<T>, options?: MutationOptions): Promise<Entity<T>>;
  /** Build entities from server/cache wire values without another request. */
  hydrate(wires: readonly Record<string, unknown>[]): Entity<T>[];
  update(entity: { readonly __KEY: FourDKey; readonly __STAMP?: number }, changes: Partial<T>, options?: MutationOptions): Promise<Entity<T>>;
  saveMany(
    rows: readonly (Partial<T> & { __KEY?: FourDKey; __STAMP?: number })[],
    options?: MutationOptions & { atomic?: boolean },
  ): Promise<Entity<T>>;
  delete(key: FourDKey, options?: MutationOptions): Promise<void>;
  deleteWhere(filter: string, params?: readonly unknown[], options?: MutationOptions): Promise<void>;
  call<R = unknown>(name: string, ...args: unknown[]): Promise<R>;
  callOn<R = unknown>(key: FourDKey, name: string, ...args: unknown[]): Promise<R>;
  openEntitySet(options?: QueryOptions & { ttlSeconds?: number }): Promise<EntitySet<T>>;
}

export interface MutationOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Application/server extension: must be supported by the target server. */
  idempotencyKey?: string;
}

export interface EntitySet<T extends object> {
  readonly id: string;
  readonly dataClass: string;
  readonly expiresAt?: number;
  page(options?: { top?: number; skip?: number; attributes?: string[]; expand?: string[]; signal?: AbortSignal }): Promise<Selection<T>>;
  refresh(): Promise<void>;
  release(): Promise<void>;
  [Symbol.asyncIterator](): AsyncGenerator<Entity<T>, void, undefined>;
}

export interface UploadOptions {
  kind: "image" | "binary";
  mimeType: string;
  fileName?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface UploadedFile {
  id: string;
  reference: { ID: string };
  raw: unknown;
}

export type FileSource =
  | Uint8Array
  | ArrayBuffer
  | Blob
  | { uri: string; bytes?: Uint8Array | ArrayBuffer; mimeType?: string };

export interface RestClient {
  request<R = unknown>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, options?: RestRequestOptions): Promise<FourDTransportResponse & { data: R }>;
  get<R = unknown>(path: string, options?: RestRequestOptions): Promise<FourDTransportResponse & { data: R }>;
  post<R = unknown>(path: string, body?: unknown, options?: RestRequestOptions): Promise<FourDTransportResponse & { data: R }>;
  put<R = unknown>(path: string, body?: unknown, options?: RestRequestOptions): Promise<FourDTransportResponse & { data: R }>;
  patch<R = unknown>(path: string, body?: unknown, options?: RestRequestOptions): Promise<FourDTransportResponse & { data: R }>;
  delete<R = unknown>(path: string, options?: RestRequestOptions): Promise<FourDTransportResponse & { data: R }>;
}

export interface RestRequestOptions {
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
  operation?: string;
  responseType?: "json" | "text" | "bytes";
}

export interface AuthManager {
  readonly state: import("./config.js").AuthState;
  readonly isAuthenticated: boolean;
  readonly userId?: string;
  readonly username?: string;
  readonly privileges: string[];
  readonly serverUnavailable?: boolean;
  onStateChange(listener: (state: AuthState) => void): () => void;
  login(credentials: LoginCredentials, context?: Record<string, unknown>): Promise<void>;
  logout(options?: { revokeServerSession?: boolean }): Promise<void>;
  restore(): Promise<boolean>;
  refresh(): Promise<boolean>;
  can(action: string, resource?: string): boolean;
  handleUnauthorized(error: unknown): Promise<boolean>;
  getRequestHeaders(): Promise<Record<string, string>>;
}

export interface FourDClient {
  readonly config: import("./config.js").FourDConfig;
  readonly uri: import("./uri/builder.js").UriBuilder;
  readonly catalog: CatalogClient;
  readonly auth: AuthManager;
  readonly context: FourDContext;
  readonly rest: RestClient;
  dataClass<T extends object = Record<string, unknown>>(name: string): DataClass<T>;
  call<R = unknown>(name: string, ...args: unknown[]): Promise<R>;
  singleton(name: string): { call<R = unknown>(functionName: string, ...args: unknown[]): Promise<R> };
  fork(options?: { scope?: FourDContext["scope"]; device?: FourDContext["device"] }): FourDClient;
  upload(source: FileSource, options: UploadOptions): Promise<UploadedFile>;
  download(uri: string, options?: { signal?: AbortSignal }): Promise<Uint8Array>;
  actions: import("./actions/actions.js").ActionRegistry;
  initialize(): Promise<void>;
  dispose(): Promise<void>;
  readonly transport: FourDTransport;
}
