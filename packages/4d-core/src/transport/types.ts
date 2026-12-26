export type FourDMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** The only HTTP abstraction the protocol core knows about. */
export interface FourDTransportRequest {
  method: FourDMethod;
  url: string;
  headers: Record<string, string>;
  body?: string | Uint8Array;
  timeoutMs: number;
  signal?: AbortSignal;
}

/** Header names are interpreted case-insensitively by the core. */
export interface FourDTransportResponse {
  status: number;
  headers: Record<string, string | string[]>;
  body: string | Uint8Array;
}

export interface FourDTransport {
  send(request: FourDTransportRequest): Promise<FourDTransportResponse>;
  dispose?(): Promise<void>;
}

/** Low-level transport failures. The core converts them into public errors. */
export type FourDTransportFailureKind =
  | "network"
  | "timeout"
  | "aborted"
  | "tls"
  | "serialization"
  | "unsupported";

export class FourDTransportError extends Error {
  readonly kind: FourDTransportFailureKind;
  override readonly cause?: unknown;

  constructor(kind: FourDTransportFailureKind, message: string, cause?: unknown) {
    super(message);
    this.name = "FourDTransportError";
    this.kind = kind;
    if (cause !== undefined) this.cause = cause;
  }
}

/**
 * Error thrown by a transport that violates the response contract. A transport
 * must never interpret an ORDA payload or decide on retries.
 */
export class FourDTransportContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FourDTransportContractError";
  }
}

/** Case-insensitive header lookup over a transport response. */
export function getHeader(
  headers: Record<string, string | string[]>,
  name: string,
): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) continue;
    return Array.isArray(value) ? value.join(", ") : value;
  }
  return undefined;
}

/** All Set-Cookie values, including transports that join them with newlines. */
export function getSetCookieHeaders(headers: Record<string, string | string[]>): string[] {
  const out: string[] = [];
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== "set-cookie") continue;
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) {
      // Some native bridges return an array as a newline-delimited string.
      for (const line of item.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) out.push(trimmed);
      }
    }
  }
  return out;
}

export function assertTransportResponse(value: unknown): asserts value is FourDTransportResponse {
  if (!value || typeof value !== "object") {
    throw new FourDTransportContractError("Transport returned a non-object response");
  }
  const response = value as Partial<FourDTransportResponse>;
  if (typeof response.status !== "number" || !Number.isFinite(response.status)) {
    throw new FourDTransportContractError("Transport response is missing a numeric status");
  }
  if (!response.headers || typeof response.headers !== "object" || Array.isArray(response.headers)) {
    throw new FourDTransportContractError("Transport response is missing headers");
  }
  if (response.body === undefined || typeof response.body !== "string" && !(response.body instanceof Uint8Array)) {
    throw new FourDTransportContractError("Transport response body must be a string or Uint8Array");
  }
}
