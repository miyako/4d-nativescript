import { Http, type HttpContent, type HttpResponse } from "@nativescript/core";
import {
  FourDTransportError,
  type FourDTransport,
  type FourDTransportRequest,
  type FourDTransportResponse,
} from "@miyako/4d-core";

function abortError(): FourDTransportError {
  return new FourDTransportError("aborted", "The request was cancelled");
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.message.toLowerCase().includes("abort"));
}

function isTimeout(error: unknown, elapsedMs: number, timeoutMs: number): boolean {
  if (error instanceof Error && (error.name === "TimeoutError" || error.message.toLowerCase().includes("timed out"))) {
    return true;
  }
  return elapsedMs >= timeoutMs;
}

function contentBytes(content: HttpContent | undefined): Uint8Array {
  if (!content) return new Uint8Array(0);
  try {
    const buffer = content.toArrayBuffer();
    if (buffer instanceof ArrayBuffer) return new Uint8Array(buffer);
  } catch {
    // Fall through to the string accessor for implementations/tests that
    // expose only the common HttpContent subset.
  }
  try {
    const text = content.toString();
    if (typeof text === "string") return new TextEncoder().encode(text);
  } catch {
    // Return an empty body; the core will report a serialization error.
  }
  return new Uint8Array(0);
}

function normalizeHeaders(headers: HttpResponse["headers"] | undefined): Record<string, string | string[]> {
  const output: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (typeof value === "string" || Array.isArray(value)) output[name] = value;
  }
  return output;
}

function raceCancellation<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * NativeScript's `@nativescript/core` Http transport.
 *
 * `Http.request` has no cancellation handle or progress callback. Cancellation
 * rejects the caller's promise immediately but cannot interrupt the underlying
 * native request; uploads/downloads remain non-streaming. Supply a custom
 * `FourDTransport` when connection pooling, pinning, streaming or real progress
 * are required.
 */
export class NativeScriptTransport implements FourDTransport {
  async send(request: FourDTransportRequest): Promise<FourDTransportResponse> {
    const started = Date.now();
    const options: {
      url: string;
      method: string;
      headers: Record<string, string>;
      content?: string | ArrayBuffer | Uint8Array;
      timeout: number;
    } = {
      url: request.url,
      method: request.method,
      headers: request.headers,
      timeout: Math.max(1, request.timeoutMs),
    };
    if (request.body !== undefined) options.content = request.body;

    let response: HttpResponse;
    try {
      response = await raceCancellation(Http.request(options), request.signal);
    } catch (error) {
      if (request.signal?.aborted || isAbort(error)) throw abortError();
      if (isTimeout(error, Date.now() - started, request.timeoutMs)) {
        throw new FourDTransportError("timeout", "NativeScript HTTP request timed out", error);
      }
      throw new FourDTransportError("network", "NativeScript HTTP request failed", error);
    }
    return {
      status: response.statusCode,
      headers: normalizeHeaders(response.headers),
      body: contentBytes(response.content),
    };
  }
}
