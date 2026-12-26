import {
  FourDTransportError,
  type FourDTransport,
  type FourDTransportRequest,
  type FourDTransportResponse,
} from "@miyako/4d-core";

function contentType(headers: Record<string, string | string[]>): string {
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === "content-type") return Array.isArray(value) ? value.join(", ") : value;
  }
  return "";
}

/** Node fetch transport for the CLI and server-side generation tooling. */
export class NodeFetchTransport implements FourDTransport {
  async send(request: FourDTransportRequest): Promise<FourDTransportResponse> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, request.timeoutMs);
    const onAbort = (): void => controller.abort();
    if (request.signal) {
      if (request.signal.aborted) controller.abort();
      else request.signal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      const response = await fetch(request.url, {
        method: request.method,
        headers: request.headers,
        ...(request.body !== undefined ? { body: request.body as never } : {}),
        signal: controller.signal,
      });
      const headers: Record<string, string> = {};
      response.headers.forEach((value, name) => {
        headers[name] = value;
      });
      const type = contentType(headers);
      const body = type.includes("json") ? await response.text() : new Uint8Array(await response.arrayBuffer());
      return { status: response.status, headers, body };
    } catch (error) {
      if (timedOut) throw new FourDTransportError("timeout", "Request timed out", error);
      if (request.signal?.aborted) throw new FourDTransportError("aborted", "Request was cancelled", error);
      throw new FourDTransportError("network", error instanceof Error ? error.message : String(error), error);
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", onAbort);
    }
  }
}
