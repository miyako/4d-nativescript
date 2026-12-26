import type { FourDConfig, ResolvedFourDConfig, FourDLogger } from "../config.js";
import type { FourDContext } from "../context/types.js";
import {
  FourDError,
  FourDNetworkError,
  FourDSerializationError,
  FourDTimeoutError,
  isFourDError,
  redactHeaders,
  type FourDErrorMapper,
} from "../errors/errors.js";
import type { CookieStore } from "../session/cookies.js";
import { cookieHeaderFor } from "../session/cookies.js";
import {
  FourDTransportError,
  assertTransportResponse,
  getSetCookieHeaders,
  type FourDMethod,
  type FourDTransport,
  type FourDTransportRequest,
  type FourDTransportResponse,
} from "../transport/types.js";
import type { UriBuilder } from "../uri/builder.js";

export type ResponseType = "json" | "text" | "bytes";

export interface RequestOptions {
  headers?: Record<string, string>;
  /** JSON-serialisable body. Ignored when rawBody is supplied. */
  body?: unknown;
  rawBody?: string | Uint8Array;
  contentType?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  operation?: string;
  responseType?: ResponseType;
  skipReauth?: boolean;
  /** Set by an application or an offline adapter; retries only with this. */
  idempotencyKey?: string;
  /** Disable automatic retry for one call. */
  retry?: boolean;
}

export interface CoreResponse<T = unknown> extends FourDTransportResponse {
  readonly data: T;
  readonly url: string;
}

/** The narrow surface protocol modules use to talk to the client. */
export interface CoreRequester {
  readonly config: FourDConfig;
  readonly resolved: ResolvedFourDConfig;
  readonly uri: UriBuilder;
  readonly logger?: FourDLogger;
  request<T = unknown>(method: FourDMethod, url: string, options?: RequestOptions): Promise<CoreResponse<T>>;
  requestRaw<T = unknown>(method: FourDMethod, url: string, options?: RequestOptions): Promise<CoreResponse<T>>;
  assertFunctionAllowed(functionName: string): void;
  currentContext(): FourDContext;
}

export interface PipelineAuthProvider {
  getRequestHeaders(): Promise<Record<string, string>>;
  handleUnauthorized(error: unknown): Promise<boolean>;
  assertLogoutIsNotInFlight?(): void;
}

const MANAGED_HEADERS = new Set([
  "cookie",
  "host",
  "content-length",
  "authorization",
  "set-cookie",
]);

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function safeHeader(headers: Record<string, string | string[]>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return Array.isArray(value) ? value.join(", ") : value;
  }
  return undefined;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface HttpPipelineOptions {
  transport: FourDTransport;
  uri: UriBuilder;
  config: FourDConfig;
  resolved: ResolvedFourDConfig;
  cookieStore?: CookieStore;
  logger?: FourDLogger;
  errorMapper: FourDErrorMapper;
  auth?: PipelineAuthProvider;
}

/**
 * Owns the transport boundary: header policy, cookies, timeouts, retries and
 * typed error conversion. Protocol modules above it never see raw HTTP.
 */
export class HttpPipeline {
  private auth?: PipelineAuthProvider;
  private readonly retryBusy = new Map<string, Promise<CoreResponse<unknown>>>();

  constructor(private readonly options: HttpPipelineOptions) {}

  setAuth(auth: PipelineAuthProvider): void {
    this.auth = auth;
  }

  /** Used by auth and restore calls that must bypass re-authentication. */
  async raw<T = unknown>(method: FourDMethod, url: string, options: RequestOptions = {}): Promise<CoreResponse<T>> {
    return this.send<T>(method, url, { ...options, skipReauth: true });
  }

  async send<T = unknown>(method: FourDMethod, url: string, options: RequestOptions = {}): Promise<CoreResponse<T>> {
    const safeUrl = this.options.uri.resolveResource(url);
    const response = await this.execute<T>(method, safeUrl, options, false);
    return response;
  }

  private requestHeaders(options: RequestOptions): Record<string, string> {
    const headers: Record<string, string> = {
      accept: "application/json",
      ...(this.options.config.headers ?? {}),
    };
    if (this.options.resolved.userAgent) headers["user-agent"] = this.options.resolved.userAgent;
    for (const [key, value] of Object.entries(options.headers ?? {})) {
      if (MANAGED_HEADERS.has(key.toLowerCase())) {
        throw new FourDError("validation", `Header "${key}" is managed by the SDK and cannot be overridden`);
      }
      headers[key] = value;
    }
    return headers;
  }

  private encodeBody(options: RequestOptions, headers: Record<string, string>): string | Uint8Array | undefined {
    if (options.rawBody !== undefined) {
      headers["content-type"] = options.contentType ?? "application/octet-stream";
      return options.rawBody;
    }
    if (options.body !== undefined) {
      headers["content-type"] = options.contentType ?? "application/json";
      try {
        return JSON.stringify(options.body);
      } catch (error) {
        throw new FourDSerializationError("Request body is not JSON serialisable", { cause: error, operation: options.operation });
      }
    }
    return undefined;
  }

  private parseBody<T>(response: FourDTransportResponse, responseType: ResponseType, operation?: string): T {
    const contentType = (safeHeader(response.headers, "content-type") ?? "").toLowerCase();
    if (responseType === "bytes") {
      if (response.body instanceof Uint8Array) return response.body as T;
      return new TextEncoder().encode(response.body) as T;
    }
    if (responseType === "text") {
      return (response.body instanceof Uint8Array ? new TextDecoder().decode(response.body) : response.body) as T;
    }
    if (response.body instanceof Uint8Array) {
      const text = new TextDecoder().decode(response.body);
      return this.parseJson<T>(text, operation);
    }
    if (response.body.trim() === "") return null as T;
    // A binary content type with the default JSON mode is a contract error.
    if (/^(image|audio|video|application\/octet-stream|application\/pdf)/.test(contentType)) {
      throw new FourDSerializationError("Response is binary; request it with responseType 'bytes'", {
        operation,
        responseBody: response.body,
      });
    }
    return this.parseJson<T>(response.body, operation);
  }

  private parseJson<T>(text: string, operation?: string): T {
    if (text.trim() === "") return null as T;
    try {
      return JSON.parse(text) as T;
    } catch (error) {
      throw new FourDSerializationError("Server response was not valid JSON", {
        cause: error,
        operation,
        responseBody: text,
      });
    }
  }

  private mapTransportFailure(error: unknown, method: FourDMethod, operation?: string, timedOut = false, aborted = false): FourDError {
    if (isFourDError(error)) return error;
    const isWrite = method !== "GET";
    if (timedOut || error instanceof FourDTransportError && error.kind === "timeout" || (error instanceof Error && error.name === "TimeoutError")) {
      return new FourDTimeoutError(
        isWrite ? "The write timed out; its outcome is unknown and it was not retried" : "The request timed out",
        { operation, retryable: !isWrite, details: isWrite ? { outcome: "unknown" } : undefined, cause: error },
      );
    }
    if (aborted || error instanceof FourDTransportError && error.kind === "aborted" || (error instanceof Error && error.name === "AbortError")) {
      return new FourDError("aborted", "The request was cancelled", { operation, cause: error });
    }
    if (error instanceof FourDTransportError) {
      if (error.kind === "serialization") {
        return new FourDSerializationError(error.message, { cause: error, operation, retryable: false });
      }
      if (error.kind === "unsupported") {
        return new FourDError("unsupported", error.message, { cause: error, operation });
      }
      if (error.kind === "tls") {
        return new FourDNetworkError(`TLS failure: ${error.message}`, { cause: error, operation, retryable: false });
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    return new FourDNetworkError(
      isWrite ? `Write outcome is unknown after a network failure: ${message}` : `Network failure: ${message}`,
      {
        cause: error,
        operation,
        retryable: !isWrite,
        details: isWrite ? { outcome: "unknown" } : undefined,
      },
    );
  }

  private async execute<T>(
    method: FourDMethod,
    url: string,
    options: RequestOptions,
    isReplay: boolean,
  ): Promise<CoreResponse<T>> {
    const operation = options.operation;
    const responseType = options.responseType ?? "json";
    const timeoutMs = options.timeoutMs ?? this.options.resolved.timeoutMs;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new FourDError("validation", "timeoutMs must be a positive number", { operation });
    }
    const maxRetries = options.retry === false ? 0 : (this.options.config.retry?.maxRetries ?? 0);
    const bodyAllowedRetry = method === "GET" || (options.idempotencyKey !== undefined && this.options.config.retry?.retryWritesWithIdempotencyKey === true);
    const attempts = 1 + (bodyAllowedRetry ? maxRetries : 0);

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      let headers: Record<string, string>;
      try {
        headers = this.requestHeaders(options);
      } catch (error) {
        throw error;
      }
      if (this.options.cookieStore) {
        try {
          const cookie = await cookieHeaderFor(this.options.cookieStore, url);
          if (cookie) headers.cookie = cookie;
        } catch (error) {
          this.options.logger?.warn?.("Cookie read failed", { operation });
        }
      }
      if (this.auth) {
        try {
          Object.assign(headers, await this.auth.getRequestHeaders());
        } catch (error) {
          throw isFourDError(error)
            ? error
            : new FourDError("authorization", "Could not obtain authentication headers", { cause: error, operation });
        }
      }
      const body = this.encodeBody(options, headers);
      const token = `${method} ${url}`;
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      let timedOut = false;
      let aborted = false;
      const controller = new AbortController();
      const abortListener = () => {
        aborted = true;
        controller.abort();
      };
      if (options.signal) {
        if (options.signal.aborted) controller.abort();
        else options.signal.addEventListener("abort", abortListener, { once: true });
      }
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timeoutHandle = setTimeout(() => {
          timedOut = true;
          controller.abort();
          reject(new FourDTransportError("timeout", `Request timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      });

      this.options.logger?.debug?.(`HTTP ${method}`, {
        url,
        headers: redactHeaders(headers),
        operation,
        responseType,
        attempt: attempt + 1,
      });

      let response: FourDTransportResponse;
      try {
        const request: FourDTransportRequest = {
          method,
          url,
          headers,
          ...(body !== undefined ? { body } : {}),
          timeoutMs,
          signal: controller.signal,
        };
        const send = this.options.transport.send(request);
        response = await Promise.race([send, timeoutPromise]);
        assertTransportResponse(response);
      } catch (error) {
        if (timeoutHandle) clearTimeout(timeoutHandle);
        options.signal?.removeEventListener("abort", abortListener);
        const mapped = this.mapTransportFailure(error, method, operation, timedOut, aborted);
        if (attempt + 1 < attempts && mapped.retryable) {
          await delay(Math.min(
            this.options.config.retry?.maxRetryDelayMs ?? 5_000,
            (this.options.config.retry?.retryDelayMs ?? 100) * 2 ** attempt,
          ));
          continue;
        }
        throw mapped;
      }
      if (timeoutHandle) clearTimeout(timeoutHandle);
      options.signal?.removeEventListener("abort", abortListener);
      void token;

      const setCookies = getSetCookieHeaders(response.headers);
      if (this.options.cookieStore && setCookies.length > 0) {
        try {
          await this.options.cookieStore.setCookies(new URL(url).origin, setCookies);
        } catch (error) {
          this.options.logger?.warn?.("Cookie persistence failed", { operation });
        }
      }

      if (response.status >= 400) {
        const low = { ...response, headers: { ...response.headers } };
        const mapped = this.options.errorMapper({
          status: response.status,
          body: this.safeParseMaybeJson(response.body),
          headers: low.headers,
          method,
          operation,
        });
        if (
          mapped.kind === "authentication" &&
          !isReplay &&
          !options.skipReauth &&
          method === "GET" &&
          this.auth
        ) {
          const retried = await this.auth.handleUnauthorized(mapped);
          if (retried) {
            return this.execute<T>(method, url, { ...options, skipReauth: true }, true);
          }
        }
        if (attempt + 1 < attempts && mapped.retryable) {
          await delay(Math.min(
            this.options.config.retry?.maxRetryDelayMs ?? 5_000,
            (this.options.config.retry?.retryDelayMs ?? 100) * 2 ** attempt,
          ));
          continue;
        }
        throw mapped;
      }

      const data = this.parseBody<T>(response, responseType, operation);
      if (responseType === "json" && isObject(data) && data.__ERROR !== undefined) {
        const mapped = this.options.errorMapper({
          status: 400,
          body: data,
          headers: response.headers,
          method,
          operation,
        });
        throw mapped;
      }
      // Expose the raw body alongside the parsed data for diagnostics.
      if (options.responseType === undefined && data !== null && typeof data !== "object" && contentTypeIsJson(response.headers)) {
        // parseBody already returned the value; no extra handling needed.
      }
      return { ...response, data, url };
    }
    throw new FourDError("http", "Request exhausted its retry budget", { operation });
  }

  private safeParseMaybeJson(body: string | Uint8Array): unknown {
    if (body instanceof Uint8Array) {
      try {
        return JSON.parse(new TextDecoder().decode(body));
      } catch {
        return body;
      }
    }
    if (!body.trim()) return null;
    try {
      return JSON.parse(body);
    } catch {
      return body;
    }
  }
}

function contentTypeIsJson(headers: Record<string, string | string[]>): boolean {
  return (safeHeader(headers, "content-type") ?? "").toLowerCase().includes("json");
}
