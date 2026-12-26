import { File, Folder, ImageSource, knownFolders, path } from "@nativescript/core";
import type { FileSource, FourDClient } from "@miyako/4d-core";

const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  pdf: "application/pdf",
  txt: "text/plain",
  json: "application/json",
  bin: "application/octet-stream",
};

function extensionOf(value: string): string {
  const leaf = value.split(/[\\/]/).pop() ?? value;
  const index = leaf.lastIndexOf(".");
  return index >= 0 ? leaf.slice(index + 1).toLowerCase() : "";
}

export function mimeTypeForPath(value: string): string {
  return MIME_BY_EXTENSION[extensionOf(value)] ?? "application/octet-stream";
}

function toUint8Array(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (raw && typeof raw === "object") {
    const candidate = raw as { bytes?: unknown; length?: unknown; getBytes?: unknown };
    if (candidate.bytes instanceof Uint8Array) return candidate.bytes;
    if (candidate.bytes instanceof ArrayBuffer) return new Uint8Array(candidate.bytes);
    if (typeof candidate.length === "number" && typeof candidate.getBytes === "function") {
      const buffer = new ArrayBuffer(candidate.length);
      (candidate.getBytes as (target: ArrayBuffer) => void)(buffer);
      return new Uint8Array(buffer);
    }
  }
  throw new Error("NativeScript returned a file payload that could not be converted to bytes");
}

/** Read the bytes of a NativeScript File or local path. */
export async function readFileBytes(source: string | File): Promise<Uint8Array> {
  const file = typeof source === "string" ? File.fromPath(source) : source;
  const raw = await file.read();
  return toUint8Array(raw);
}

/** Build a platform-independent file source for the core upload service. */
export async function fileSourceFromPath(
  source: string | File,
  mimeType?: string,
): Promise<FileSource & { bytes: Uint8Array; mimeType: string }> {
  const file = typeof source === "string" ? File.fromPath(source) : source;
  return {
    uri: file.path,
    bytes: await readFileBytes(file),
    mimeType: mimeType ?? mimeTypeForPath(file.path),
  };
}

/** Write bytes to a local path. Returns the path for later cleanup. */
export async function writeFileBytes(target: string | File, bytes: Uint8Array): Promise<string> {
  const file = typeof target === "string" ? File.fromPath(target) : target;
  const folder = file.parent;
  if (folder && !folder.exists) folder.create();
  await file.write(bytes as unknown as ArrayBuffer);
  return file.path;
}

export function imageSourceFromPath(value: string): ImageSource {
  return ImageSource.fromFile(value);
}

export function imageSourceFromBytes(bytes: Uint8Array): ImageSource {
  return ImageSource.fromData(bytes as unknown as ArrayBuffer);
}

export interface MediaPickerBridge {
  pickImage(): Promise<string | null>;
  captureImage(): Promise<string | null>;
  pickFile?(mimeTypes?: readonly string[]): Promise<string | null>;
}

let mediaPicker: MediaPickerBridge | undefined;

/**
 * Bridges an application-selected NativeScript camera/photo-picker plugin
 * (for example @nativescript/camera) without making it an SDK dependency.
 */
export function setMediaPickerBridge(bridge: MediaPickerBridge | undefined): void {
  mediaPicker = bridge;
}

function requirePicker(): MediaPickerBridge {
  if (!mediaPicker) {
    throw new Error(
      "No media picker is configured. Use setMediaPickerBridge with a NativeScript camera/photo-library plugin.",
    );
  }
  return mediaPicker;
}

export async function pickImagePath(): Promise<string | null> {
  return requirePicker().pickImage();
}

export async function captureImagePath(): Promise<string | null> {
  return requirePicker().captureImage();
}

export async function pickFilePath(mimeTypes?: readonly string[]): Promise<string | null> {
  const picker = requirePicker();
  if (!picker.pickFile) throw new Error("The configured media picker does not support file picking");
  return picker.pickFile(mimeTypes);
}

function safeCacheKey(value: string): string {
  let output = "";
  for (const character of value) {
    output += /[a-zA-Z0-9._-]/.test(character) ? character : "_";
  }
  return output.slice(0, 160) || "media";
}

/** Temporary media cache with explicit cleanup and cache invalidation. */
export class MediaCache {
  readonly folder: Folder;
  private readonly pending = new Map<string, Promise<string>>();

  constructor(folderName = "4d-media-cache") {
    this.folder = Folder.fromPath(path.join(knownFolders.temp().path, folderName));
    if (!this.folder.exists) this.folder.create();
  }

  pathFor(key: string, extension = "bin"): string {
    const ext = extension.replace(/^\./, "").replace(/[^a-zA-Z0-9]/g, "") || "bin";
    return path.join(this.folder.path, `${safeCacheKey(key)}.${ext}`);
  }

  async download(
    client: FourDClient,
    remoteUri: string,
    key: string,
    extension = "bin",
  ): Promise<string> {
    const target = this.pathFor(key, extension);
    const existing = File.fromPath(target);
    if (existing.exists) return target;
    const running = this.pending.get(target);
    if (running) return running;
    const task = client.download(remoteUri).then(async (bytes) => {
      await writeFileBytes(existing, bytes);
      return target;
    });
    this.pending.set(target, task);
    try {
      return await task;
    } finally {
      this.pending.delete(target);
    }
  }

  async downloadImageSource(client: FourDClient, remoteUri: string, key: string, extension = "png"): Promise<ImageSource> {
    const local = await this.download(client, remoteUri, key, extension);
    return imageSourceFromPath(local);
  }

  invalidate(key: string, extension = "bin"): boolean {
    const file = File.fromPath(this.pathFor(key, extension));
    return file.exists ? file.removeSync() : false;
  }

  clear(): void {
    if (this.folder.exists) this.folder.removeSync();
    this.folder.create();
  }
}
