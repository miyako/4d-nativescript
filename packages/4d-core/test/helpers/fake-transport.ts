import type { FourDTransport, FourDTransportRequest, FourDTransportResponse } from "../../src/index.js";

export type FakeResponder = (
  request: FourDTransportRequest,
) => FourDTransportResponse | Promise<FourDTransportResponse>;

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): FourDTransportResponse {
  return {
    status,
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  };
}

export function bytesResponse(body: Uint8Array, status = 200, headers: Record<string, string> = {}): FourDTransportResponse {
  return { status, headers, body };
}

export class FakeTransport implements FourDTransport {
  readonly requests: FourDTransportRequest[] = [];
  private readonly responder: FakeResponder;

  constructor(responder: FakeResponder) {
    this.responder = responder;
  }

  async send(request: FourDTransportRequest): Promise<FourDTransportResponse> {
    this.requests.push(request);
    return this.responder(request);
  }
}

export function lastRequest(transport: FakeTransport): FourDTransportRequest {
  const request = transport.requests.at(-1);
  if (!request) throw new Error("No request was recorded");
  return request;
}
