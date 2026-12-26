import { ActionRegistry } from "../actions/actions.js";
import { DefaultAuthManager, type AuthBackend } from "../auth/auth.js";
import { CatalogClient } from "../catalog/catalog.js";
import {
  DEFAULT_PAGE_SIZE,
  DEFAULT_TIMEOUT_MS,
  MAX_PAGE_SIZE,
  type FourDConfig,
  type ResolvedFourDConfig,
} from "../config.js";
import { ContextManager } from "../context/context.js";
import { forkContext } from "../context/types.js";
import type { FourDContext, FourDScope } from "../context/types.js";
import { FourDDataClass } from "../datastore/data-class.js";
import { FourDError, defaultErrorMapper } from "../errors/errors.js";
import { FunctionInvoker } from "../functions/functions.js";
import { MemoryCookieStore, MemorySessionPersistence, type CookieStore, type SessionPersistence } from "../session/cookies.js";
import type { FourDMethod, FourDTransport, FourDTransportResponse } from "../transport/types.js";
import type {
  AuthManager,
  DataClass,
  FileSource,
  FourDClient,
  RestClient,
  RestRequestOptions,
  UploadOptions,
  UploadedFile,
} from "../types.js";
import { UploadClient } from "../upload/upload.js";
import { UriBuilder } from "../uri/builder.js";
import {
  HttpPipeline,
  type CoreRequester,
  type CoreResponse,
  type RequestOptions,
} from "./requester.js";

function positiveInteger(value: number | undefined, fallback: number, name: string, min = 1): number {
  const result = value ?? fallback;
  if (!Number.isInteger(result) || result < min) {
    throw new FourDError("validation", `${name} must be an integer >= ${min}`);
  }
  return result;
}

function provideIds(config: FourDConfig, uri: UriBuilder): { resolved: ResolvedFourDConfig; serverId: string } {
  const serverId = config.serverId ?? `${uri.baseUrl}${uri.restPath}`;
  if (!serverId) throw new FourDError("validation", "serverId must not be empty");
  const defaultPageSize = positiveInteger(config.defaultPageSize, DEFAULT_PAGE_SIZE, "defaultPageSize");
  const maxPageSize = positiveInteger(config.maxPageSize, MAX_PAGE_SIZE, "maxPageSize");
  if (defaultPageSize > maxPageSize) {
    throw new FourDError("validation", "defaultPageSize must not exceed maxPageSize");
  }
  return {
    serverId,
    resolved: {
      baseUrl: uri.baseUrl,
      restPath: uri.restPath,
      serverId,
      applicationId: config.applicationId ?? serverId,
      timeoutMs: positiveInteger(config.timeoutMs, DEFAULT_TIMEOUT_MS, "timeoutMs"),
      defaultPageSize,
      maxPageSize,
      allowInsecureHttp: config.allowInsecureHttp === true,
      userAgent: config.userAgent ?? "nativescript-4d/0.1.0",
    },
  };
}

/** Raw REST escape hatch. Paths starting with "/" are relative to the REST root. */
class DefaultRestClient implements RestClient {
  constructor(private readonly requester: CoreRequester) {}

  private async call<R>(
    method: FourDMethod,
    path: string,
    options: RestRequestOptions = {},
  ): Promise<CoreResponse<R>> {
    if (typeof path !== "string" || !path) throw new FourDError("validation", "REST path is required");
    const url = this.requester.uri.resolveResource(path);
    if (options.headers && Object.keys(options.headers).some((name) => ["cookie", "authorization", "host"].includes(name.toLowerCase()))) {
      throw new FourDError("validation", "REST headers cannot override SDK-managed cookie or authorization headers");
    }
    return this.requester.request<R>(method, url, {
      ...(options.headers ? { headers: options.headers } : {}),
      ...(options.body !== undefined ? { body: options.body } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      operation: options.operation ?? `rest:${method}:${path}`,
      ...(options.responseType ? { responseType: options.responseType } : {}),
    });
  }

  request<R = unknown>(method: FourDMethod, path: string, options?: RestRequestOptions): Promise<CoreResponse<R>> {
    return this.call<R>(method, path, options);
  }
  get<R = unknown>(path: string, options?: RestRequestOptions): Promise<CoreResponse<R>> {
    return this.call<R>("GET", path, options);
  }
  post<R = unknown>(path: string, body?: unknown, options?: RestRequestOptions): Promise<CoreResponse<R>> {
    return this.call<R>("POST", path, { ...options, ...(body !== undefined ? { body } : {}) });
  }
  put<R = unknown>(path: string, body?: unknown, options?: RestRequestOptions): Promise<CoreResponse<R>> {
    return this.call<R>("PUT", path, { ...options, ...(body !== undefined ? { body } : {}) });
  }
  patch<R = unknown>(path: string, body?: unknown, options?: RestRequestOptions): Promise<CoreResponse<R>> {
    return this.call<R>("PATCH", path, { ...options, ...(body !== undefined ? { body } : {}) });
  }
  delete<R = unknown>(path: string, options?: RestRequestOptions): Promise<CoreResponse<R>> {
    return this.call<R>("DELETE", path, options);
  }
}

/** Shared implementation behind the root client and immutable context forks. */
class FourDClientRoot implements FourDClient, CoreRequester {
  readonly resolved: ResolvedFourDConfig;
  readonly uri: UriBuilder;
  readonly catalog: CatalogClient;
  readonly auth: AuthManager;
  readonly actions: ActionRegistry;
  readonly uploads: UploadClient;
  readonly transport: FourDTransport;
  readonly logger: FourDConfig["logger"];
  private readonly contextManager: ContextManager;
  private readonly pipeline: HttpPipeline;
  private readonly cookieStore: CookieStore;
  private readonly persistence: SessionPersistence;
  private readonly dataClasses = new Map<string, FourDDataClass<object>>();
  private readonly functions: FunctionInvoker;
  private readonly restClientInstance: RestClient;
  private disposed = false;

  get config(): FourDConfig {
    return this.rawConfig;
  }

  get rest(): RestClient {
    return this.restClientInstance;
  }

  get context(): FourDContext {
    return this.contextManager.current();
  }

  constructor(private readonly rawConfig: FourDConfig) {
    if (!rawConfig || typeof rawConfig.baseUrl !== "string") {
      throw new FourDError("validation", "FourDConfig.baseUrl is required");
    }
    if (!rawConfig.transport) throw new FourDError("validation", "FourDConfig.transport is required");
    this.uri = new UriBuilder(rawConfig.baseUrl, {
      allowInsecureHttp: rawConfig.allowInsecureHttp === true,
      restPath: rawConfig.restPath,
    });
    this.logger = rawConfig.logger;
    const ids = provideIds(rawConfig, this.uri);
    this.resolved = ids.resolved;
    this.transport = rawConfig.transport;
    this.cookieStore = rawConfig.cookieStore ?? new MemoryCookieStore();
    this.persistence = rawConfig.sessionPersistence ?? new MemorySessionPersistence();
    this.contextManager = new ContextManager({
      baseUrl: this.uri.baseUrl,
      requestId: rawConfig.requestId ?? (() => `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`),
    });
    this.pipeline = new HttpPipeline({
      transport: rawConfig.transport,
      uri: this.uri,
      config: rawConfig,
      resolved: this.resolved,
      cookieStore: this.cookieStore,
      ...(rawConfig.logger ? { logger: rawConfig.logger } : {}),
      errorMapper: rawConfig.errorMapper ?? defaultErrorMapper,
    });
    this.catalog = new CatalogClient(this, {
      onChange: (catalog) => {
        this.contextManager.updateServer({
          ...(catalog.uniqId !== undefined ? { uniqId: catalog.uniqId } : {}),
          catalogHash: catalog.hash,
        });
      },
    });
    const mode = rawConfig.auth ?? { mode: "guest" as const };
    const backend: AuthBackend = {
      mode,
      serverId: this.resolved.serverId,
      origin: this.uri.origin,
      request: this,
      cookieStore: this.cookieStore,
      sessionPersistence: this.persistence,
      ...(rawConfig.getCredentials ? { getCredentials: rawConfig.getCredentials } : {}),
      forwardedContextFields: rawConfig.forwardedContextFields ?? [],
      resolveCustomPath: (path) => this.resolveCustomPath(path),
    };
    this.auth = new DefaultAuthManager(backend);
    this.pipeline.setAuth(this.auth);
    this.auth.onStateChange((state) => {
      this.contextManager.updateSession({
        state,
        ...(this.auth.userId !== undefined ? { userId: this.auth.userId } : {}),
        privileges: this.auth.privileges,
      });
    });
    this.functions = new FunctionInvoker(this);
    this.restClientInstance = new DefaultRestClient(this);
    this.uploads = new UploadClient(this);
    this.actions = new ActionRegistry(() => this.context);
    // Catalog helpers are exposed on the catalog client; no action is registered
    // implicitly because server function names are not guaranteed by protocol.
  }

  private resolveCustomPath(path: string): string {
    if (!path) throw new FourDError("validation", "Custom auth path is required");
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(path) || path.startsWith("//")) {
      return this.uri.resolveResource(path);
    }
    if (path.startsWith("/")) {
      // Custom authentication endpoints often live outside /rest.
      const normalized = path.replace(/\/{2,}/g, "/");
      const target = new URL(normalized, `${this.uri.origin}/`);
      if (target.origin !== this.uri.origin) throw new FourDError("validation", "Custom auth path must stay on the server origin");
      return target.toString();
    }
    return this.uri.resolveResource(path);
  }

  private assertUsable(): void {
    if (this.disposed) throw new FourDError("offline", "This client has been disposed");
  }

  request<T = unknown>(method: FourDMethod, url: string, options: RequestOptions = {}): Promise<CoreResponse<T>> {
    this.assertUsable();
    return this.pipeline.send<T>(method, url, options);
  }

  requestRaw<T = unknown>(method: FourDMethod, url: string, options: RequestOptions = {}): Promise<CoreResponse<T>> {
    this.assertUsable();
    return this.pipeline.raw<T>(method, url, options);
  }

  currentContext(): FourDContext {
    return this.context;
  }

  assertFunctionAllowed(functionName: string): void {
    const allowlist = this.rawConfig.functionAllowlist;
    if (allowlist && !allowlist.includes(functionName)) {
      throw new FourDError("authorization", `Function "${functionName}" is not in the application allowlist`, {
        operation: `function:${functionName}`,
      });
    }
  }

  dataClass<T extends object = Record<string, unknown>>(name: string): DataClass<T> {
    this.assertUsable();
    let existing = this.dataClasses.get(name);
    if (!existing) {
      existing = new FourDDataClass<object>(name, this, this.catalog) as FourDDataClass<object>;
      this.dataClasses.set(name, existing);
    }
    return existing as unknown as DataClass<T>;
  }

  call<R = unknown>(name: string, ...args: unknown[]): Promise<R> {
    return this.functions.datastore<R>(name, args);
  }

  singleton(name: string): { call<R = unknown>(functionName: string, ...args: unknown[]): Promise<R> } {
    this.assertFunctionAllowed(name);
    return {
      call: <R = unknown>(functionName: string, ...args: unknown[]) =>
        this.functions.singleton<R>(name, functionName, args),
    };
  }

  fork(options: { scope?: FourDScope; device?: FourDContext["device"] } = {}): FourDClient {
    return new FourDForkedClient(this, options.scope, options.device);
  }

  upload(source: FileSource, options: UploadOptions): Promise<UploadedFile> {
    this.assertUsable();
    return this.uploads.upload(source, options);
  }

  download(uri: string, options?: { signal?: AbortSignal }): Promise<Uint8Array> {
    this.assertUsable();
    return this.uploads.download(uri, options);
  }

  async initialize(): Promise<void> {
    this.assertUsable();
    await this.auth.restore();
    await this.catalog.load();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await this.transport.dispose?.();
  }
}

/** Context fork. Protocol services and the authenticated session are shared. */
class FourDForkedClient implements FourDClient {
  readonly actions: ActionRegistry;

  constructor(
    private readonly root: FourDClientRoot,
    private readonly scope?: FourDScope,
    private readonly device?: FourDContext["device"],
  ) {
    this.actions = new ActionRegistry(() => this.context);
  }

  get config(): FourDConfig {
    return this.root.config;
  }
  get uri(): UriBuilder {
    return this.root.uri;
  }
  get catalog(): CatalogClient {
    return this.root.catalog;
  }
  get auth(): AuthManager {
    return this.root.auth;
  }
  get transport(): FourDTransport {
    return this.root.transport;
  }
  get context(): FourDContext {
    return forkContext(this.root.context, {
      scope: this.scope,
      device: this.device,
      requestId: this.root.config.requestId?.() ?? `fork-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    });
  }
  get rest(): RestClient {
    return this.root.rest;
  }
  dataClass<T extends object = Record<string, unknown>>(name: string): DataClass<T> {
    return this.root.dataClass<T>(name);
  }
  call<R = unknown>(name: string, ...args: unknown[]): Promise<R> {
    return this.root.call<R>(name, ...args);
  }
  singleton(name: string): { call<R = unknown>(functionName: string, ...args: unknown[]): Promise<R> } {
    return this.root.singleton(name);
  }
  fork(options: { scope?: FourDScope; device?: FourDContext["device"] } = {}): FourDClient {
    return new FourDForkedClient(
      this.root,
      { ...this.scope, ...options.scope },
      { ...this.device, ...options.device },
    );
  }
  upload(source: FileSource, options: UploadOptions): Promise<UploadedFile> {
    return this.root.upload(source, options);
  }
  download(uri: string, options?: { signal?: AbortSignal }): Promise<Uint8Array> {
    return this.root.download(uri, options);
  }
  initialize(): Promise<void> {
    return this.root.initialize();
  }
  dispose(): Promise<void> {
    return this.root.dispose();
  }
}

/** Create a protocol client. NativeScript apps normally use `new FourD(...)` instead. */
export function createClient(config: FourDConfig): FourDClient {
  return new FourDClientRoot(config);
}
