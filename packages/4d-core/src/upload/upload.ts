import type { CoreRequester } from "../client/requester.js";
import { FourDError, FourDSerializationError } from "../errors/errors.js";
import { DeferredBlob } from "../serialization/index.js";
import type { FileSource, UploadOptions, UploadedFile } from "../types.js";

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Convert supported source values to bytes without requiring a file-system API. */
export async function readFileSource(source: FileSource): Promise<Uint8Array> {
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  if (typeof Blob !== "undefined" && source instanceof Blob) {
    return new Uint8Array(await source.arrayBuffer());
  }
  if (isObject(source) && "bytes" in source) {
    const bytes = source.bytes;
    if (bytes instanceof Uint8Array) return bytes;
    if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  }
  throw new FourDError(
    "unsupported",
    "FileSource has no bytes. Read a NativeScript File into a Uint8Array with the platform adapter before uploading",
    { operation: "upload" },
  );
}

function extractUploadId(raw: unknown): string | undefined {
  if (typeof raw === "string" || typeof raw === "number") return String(raw);
  if (!isObject(raw)) return undefined;
  const value = raw.ID ?? raw.id ?? (isObject(raw.result) ? raw.result.ID ?? raw.result.id : undefined);
  return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
}

/** Upload/download service for the two documented 4D binary upload modes. */
export class UploadClient {
  constructor(private readonly requester: CoreRequester) {}

  async upload(source: FileSource, options: UploadOptions): Promise<UploadedFile> {
    if (options.kind !== "image" && options.kind !== "binary") {
      throw new FourDError("validation", "Upload kind must be image or binary");
    }
    if (!options.mimeType || !options.mimeType.includes("/")) {
      throw new FourDError("validation", "Upload requires a valid MIME type");
    }
    const bytes = await readFileSource(source);
    const query = options.kind === "image" ? { $rawPict: true } : { $binary: true };
    const url = this.requester.uri.withQuery(this.requester.uri.upload(), query);
    const response = await this.requester.request<unknown>("POST", url, {
      rawBody: bytes,
      contentType: options.mimeType,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      operation: "upload",
    });
    const id = extractUploadId(response.data);
    if (!id) {
      throw new FourDError("protocol", "Upload response did not contain an upload ID", {
        responseBody: response.data,
        operation: "upload",
      });
    }
    return { id, reference: { ID: id }, raw: response.data };
  }

  async download(uri: string | DeferredBlob, options: { signal?: AbortSignal } = {}): Promise<Uint8Array> {
    const target = typeof uri === "string" ? uri : uri.uri;
    const resolved = this.requester.uri.resolveRestUri(target);
    const response = await this.requester.request<Uint8Array>("GET", resolved, {
      responseType: "bytes",
      headers: { accept: "*/*" },
      signal: options.signal,
      operation: "download",
    });
    if (!(response.data instanceof Uint8Array)) {
      throw new FourDSerializationError("Binary download did not return bytes", { operation: "download" });
    }
    return response.data;
  }

  /** Resolve an image deferred descriptor into a binary request URL. */
  imageUri(deferred: DeferredBlob | { __deferred: { uri: string; image?: boolean } }, options: { format?: string; version?: number } = {}): string {
    const descriptor = deferred instanceof DeferredBlob ? deferred.uri : deferred.__deferred.uri;
    const params: Record<string, string | number | undefined> = {};
    if (options.format !== undefined) params.$imageformat = options.format;
    if (options.version !== undefined) params.$version = options.version;
    return this.requester.uri.withQuery(this.requester.uri.resolveRestUri(descriptor), params);
  }
}
