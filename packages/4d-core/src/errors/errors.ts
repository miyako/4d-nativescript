/**
 * Stable, typed error hierarchy for the 4D SDK.
 *
 * Server messages are considered untrusted data. The original response is kept
 * for diagnostics, but secrets are redacted before it is attached or logged.
 */

export type FourDErrorKind =
  | "network"
  | "timeout"
  | "protocol"
  | "http"
  | "authentication"
  | "session-expired"
  | "session-unavailable"
  | "forbidden"
  | "not-found"
  | "validation"
  | "conflict"
  | "offline"
  | "serialization"
  | "unsupported"
  | "authorization"
  | "unknown-outcome"
  | "aborted";

export interface FourDErrorOptions {
  status?: number;
  serverCode?: string | number;
  serverMessage?: string;
  responseBody?: unknown;
  requestId?: string;
  retryable?: boolean;
  operation?: string;
  details?: Record<string, unknown>;
  cause?: unknown;
}

const SECRET_KEY = /(password|passwd|authorization|cookie|token|secret|credential|api[-_]?key)/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Deeply clone a diagnostic value while replacing secrets. Handles cycles. */
export function redactSecrets(value: unknown, seen = new WeakMap<object, unknown>()): unknown {
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Uint8Array) return `[binary ${value.byteLength} bytes]`;
  if (value instanceof ArrayBuffer) return `[binary ${value.byteLength} bytes]`;
  const existing = seen.get(value);
  if (existing !== undefined) return existing;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (const item of value) out.push(redactSecrets(item, seen));
    return out;
  }
  if (!isPlainObject(value)) return "[object]";
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const [key, item] of Object.entries(value)) {
    out[key] = SECRET_KEY.test(key) ? "[redacted]" : redactSecrets(item, seen);
  }
  return out;
}

/** Redact sensitive HTTP headers before logging or attaching diagnostics. */
export function redactHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    out[key] = SECRET_KEY.test(key) ? "[redacted]" : Array.isArray(value) ? value.join(", ") : value;
  }
  return out;
}

export class FourDError extends Error {
  readonly kind: FourDErrorKind;
  readonly status?: number;
  readonly serverCode?: string | number;
  readonly serverMessage?: string;
  readonly responseBody?: unknown;
  readonly requestId?: string;
  readonly retryable: boolean;
  readonly operation?: string;
  readonly details?: Record<string, unknown>;
  override readonly cause?: unknown;

  constructor(kind: FourDErrorKind, message: string, options: FourDErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "FourDError";
    this.kind = kind;
    if (options.status !== undefined) this.status = options.status;
    if (options.serverCode !== undefined) this.serverCode = options.serverCode;
    if (options.serverMessage !== undefined) this.serverMessage = options.serverMessage;
    if (options.responseBody !== undefined) this.responseBody = redactSecrets(options.responseBody);
    if (options.requestId !== undefined) this.requestId = options.requestId;
    this.retryable = options.retryable ?? false;
    if (options.operation !== undefined) this.operation = options.operation;
    if (options.details !== undefined) this.details = options.details;
    if (options.cause !== undefined) this.cause = options.cause;
  }

  /** Alias for consumers that follow the broader server-error vocabulary. */
  get serverMessageValue(): string | undefined {
    return this.serverMessage;
  }

  get code(): string {
    return this.kind;
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      kind: this.kind,
      message: this.message,
      status: this.status,
      serverCode: this.serverCode,
      serverMessage: this.serverMessage,
      requestId: this.requestId,
      retryable: this.retryable,
      operation: this.operation,
    };
  }
}

export class FourDNetworkError extends FourDError {
  constructor(message: string, options: FourDErrorOptions = {}) {
    super("network", message, { retryable: true, ...options });
    this.name = "FourDNetworkError";
  }
}

export class FourDTimeoutError extends FourDError {
  constructor(message: string, options: FourDErrorOptions = {}) {
    super("timeout", message, { retryable: true, ...options });
    this.name = "FourDTimeoutError";
  }
}

export class FourDProtocolError extends FourDError {
  constructor(message: string, options: FourDErrorOptions = {}) {
    super("protocol", message, options);
    this.name = "FourDProtocolError";
  }
}

export class FourDHttpError extends FourDError {
  constructor(message: string, options: FourDErrorOptions = {}) {
    super("http", message, options);
    this.name = "FourDHttpError";
  }
}

export class FourDAuthError extends FourDError {
  constructor(message: string, options: FourDErrorOptions = {}) {
    super("authentication", message, options);
    this.name = "FourDAuthError";
  }
}

export class FourDSessionUnavailableError extends FourDError {
  constructor(message: string, options: FourDErrorOptions = {}) {
    super("session-unavailable", message, options);
    this.name = "FourDSessionUnavailableError";
  }
}

export class FourDForbiddenError extends FourDError {
  constructor(message: string, options: FourDErrorOptions = {}) {
    super("forbidden", message, options);
    this.name = "FourDForbiddenError";
  }
}

export class FourDNotFoundError extends FourDError {
  constructor(message: string, options: FourDErrorOptions = {}) {
    super("not-found", message, options);
    this.name = "FourDNotFoundError";
  }
}

export class FourDValidationError extends FourDError {
  constructor(message: string, options: FourDErrorOptions = {}) {
    super("validation", message, options);
    this.name = "FourDValidationError";
  }
}

export class FourDConflictError extends FourDError {
  readonly base?: unknown;
  readonly local?: unknown;
  readonly server?: unknown;
  readonly baseStamp?: number;
  readonly serverStamp?: number;
  readonly conflictingAttributes?: string[];

  constructor(message: string, options: FourDErrorOptions & {
    base?: unknown;
    local?: unknown;
    server?: unknown;
    baseStamp?: number;
    serverStamp?: number;
    conflictingAttributes?: string[];
  } = {}) {
    super("conflict", message, options);
    this.name = "FourDConflictError";
    if (options.base !== undefined) this.base = options.base;
    if (options.local !== undefined) this.local = options.local;
    if (options.server !== undefined) this.server = options.server;
    if (options.baseStamp !== undefined) this.baseStamp = options.baseStamp;
    if (options.serverStamp !== undefined) this.serverStamp = options.serverStamp;
    if (options.conflictingAttributes !== undefined) this.conflictingAttributes = options.conflictingAttributes;
  }
}

export class FourDOfflineError extends FourDError {
  constructor(message: string, options: FourDErrorOptions = {}) {
    super("offline", message, options);
    this.name = "FourDOfflineError";
  }
}

export class FourDSerializationError extends FourDError {
  constructor(message: string, options: FourDErrorOptions = {}) {
    super("serialization", message, options);
    this.name = "FourDSerializationError";
  }
}

export class FourDUnsupportedFeatureError extends FourDError {
  constructor(message: string, options: FourDErrorOptions = {}) {
    super("unsupported", message, options);
    this.name = "FourDUnsupportedFeatureError";
  }
}

export function isFourDError(value: unknown): value is FourDError {
  return value instanceof FourDError;
}

export interface ServerErrorInfo {
  message?: string;
  code?: string | number;
  statusText?: string;
  raw: unknown;
}

function primitiveCode(value: unknown): string | number | undefined {
  return typeof value === "string" || typeof value === "number" ? value : undefined;
}

/** Extract useful diagnostics from the several error envelopes 4D emits. */
export function extractServerErrorInfo(body: unknown): ServerErrorInfo {
  if (body === null || body === undefined) return { raw: body };
  if (typeof body === "string") {
    const text = body.trim();
    if (!text) return { raw: body };
    try {
      return extractServerErrorInfo(JSON.parse(text));
    } catch {
      return { message: text.slice(0, 500), raw: body };
    }
  }
  if (typeof body !== "object" || Array.isArray(body)) return { raw: body };
  const root = body as Record<string, unknown>;
  const out: ServerErrorInfo = { raw: body };
  const envelope = root.__ERROR ?? root.error ?? root.errors;
  const candidate = Array.isArray(envelope) ? envelope.find((v) => !!v && typeof v === "object") : envelope;
  if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
    const obj = candidate as Record<string, unknown>;
    out.code = primitiveCode(obj.errCode) ?? primitiveCode(obj.code);
    const message = typeof obj.message === "string" ? obj.message : typeof obj.msg === "string" ? obj.msg : undefined;
    if (message) out.message = message;
    if (typeof obj.statusText === "string") out.statusText = obj.statusText;
  } else if (typeof candidate === "string") {
    out.message = candidate;
  }
  const status = root.__STATUS;
  if (status && typeof status === "object" && !Array.isArray(status)) {
    const obj = status as Record<string, unknown>;
    if (!out.message && typeof obj.message === "string") out.message = obj.message;
    if (!out.message && typeof obj.error === "string") out.message = obj.error;
    if (typeof obj.statusText === "string") out.statusText = obj.statusText;
    if (out.code === undefined) out.code = primitiveCode(obj.code);
  }
  if (!out.message && typeof root.message === "string") out.message = root.message;
  return out;
}

function isPermissionCode(code: string | number | undefined): boolean {
  return code !== undefined && ["1559", "1608"].includes(String(code));
}

function isConflictCode(code: string | number | undefined): boolean {
  return code !== undefined && ["1263", "2016"].includes(String(code));
}

export interface ErrorMappingContext {
  status: number;
  body: unknown;
  headers?: Record<string, string | string[]>;
  method?: string;
  operation?: string;
}

export type FourDErrorMapper = (context: ErrorMappingContext) => FourDError;

/** Conservative default mapping. Applications may replace it in the config. */
export function defaultErrorMapper(context: ErrorMappingContext): FourDError {
  const info = extractServerErrorInfo(context.body);
  const text = info.message ?? info.statusText ?? "";
  const status = context.status;
  const options: FourDErrorOptions = {
    status,
    operation: context.operation,
    serverMessage: info.message,
    responseBody: context.body,
    requestId: context.headers?.["x-request-id"] as string | undefined,
    retryable: status === 429 || status >= 500,
  };
  if (info.code !== undefined) options.serverCode = info.code;

  if (status === 401) {
    if (isPermissionCode(info.code) || /permission|not allowed|access denied|権限/i.test(text)) {
      return new FourDForbiddenError(text || "The authenticated user is not allowed to perform this operation", options);
    }
    return new FourDAuthError(text || "Authentication is required or the session expired", options);
  }
  if (status === 402) {
    return new FourDForbiddenError(text || "The 4D server refused the request because of a license limit", options);
  }
  if (status === 403) return new FourDForbiddenError(text || "Request forbidden", options);
  if (status === 404) return new FourDNotFoundError(text || "Resource not found", options);
  if (status === 409 || isConflictCode(info.code)) {
    return new FourDConflictError(text || "Conflict", options);
  }
  if (status === 400 || status === 422) {
    return new FourDValidationError(text || "The server rejected the request", options);
  }
  return new FourDHttpError(text || `HTTP ${status} from the 4D server`, options);
}
