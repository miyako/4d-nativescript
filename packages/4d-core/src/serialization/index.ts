import { FourDSerializationError } from "../errors/errors.js";

/** A 4D duration. Wire values are normally integer seconds. */
export class FourDDuration {
  readonly seconds: number;

  constructor(seconds: number) {
    if (!Number.isFinite(seconds)) throw new FourDSerializationError("Duration seconds must be finite");
    this.seconds = seconds;
  }

  static fromWire(value: unknown): FourDDuration {
    if (typeof value === "number") return new FourDDuration(value);
    if (typeof value === "string") {
      const text = value.trim();
      if (/^-?\d+(?:\.\d+)?$/.test(text)) return new FourDDuration(Number(text));
      const match = /^(-)?(?:(\d+)d)?\s*(?:(\d+):)?(\d{1,2}):(\d{2})(?:\.(\d+))?$/.exec(text);
      if (match) {
        const sign = match[1] ? -1 : 1;
        const days = Number(match[2] ?? 0);
        const hours = Number(match[3] ?? 0);
        const minutes = Number(match[4] ?? 0);
        const seconds = Number(match[5] ?? 0);
        const fraction = match[6] ? Number(`0.${match[6]}`) : 0;
        return new FourDDuration(sign * (days * 86400 + hours * 3600 + minutes * 60 + seconds + fraction));
      }
    }
    throw new FourDSerializationError("Unsupported 4D duration wire value");
  }

  static fromWireOrDate(value: unknown): FourDDuration {
    if (value instanceof Date) return new FourDDuration(Math.trunc((value.getTime() - Date.UTC(1899, 11, 31)) / 1000));
    return FourDDuration.fromWire(value);
  }

  toSeconds(): number {
    return this.seconds;
  }

  toWire(): number {
    return this.seconds;
  }

  toString(): string {
    const sign = this.seconds < 0 ? "-" : "";
    const total = Math.abs(this.seconds);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = Math.floor(total % 60);
    const fraction = Math.round((total - Math.floor(total)) * 1000);
    const suffix = fraction ? `.${String(fraction).padStart(3, "0")}` : "";
    return `${sign}${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}${suffix}`;
  }

  valueOf(): number {
    return this.seconds;
  }

  toJSON(): number {
    return this.seconds;
  }
}

/** 4D date-only values are interpreted as UTC to avoid device timezone drift. */
export function parseFourDDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return new Date(value.getTime());
  if (typeof value !== "string" && typeof value !== "number") {
    throw new FourDSerializationError("Unsupported 4D date wire value");
  }
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return null;
    // A 4D date-only value must not be parsed as local midnight.
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
      const parsed = new Date(`${text}T00:00:00.000Z`);
      if (Number.isNaN(parsed.getTime())) throw new FourDSerializationError("Invalid 4D date");
      return parsed;
    }
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new FourDSerializationError("Invalid 4D date");
  return parsed;
}

export function formatFourDDate(value: Date): string {
  if (Number.isNaN(value.getTime())) throw new FourDSerializationError("Cannot serialize an invalid Date");
  return value.toISOString();
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Small dependency-free base64 encoder for entity and upload wire values. */
export function base64Encode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += BASE64[a >> 2];
    out += BASE64[((a & 0x03) << 4) | ((b ?? 0) >> 4)];
    out += b === undefined ? "=" : BASE64[((b & 0x0f) << 2) | ((c ?? 0) >> 6)];
    out += c === undefined ? "=" : BASE64[c & 0x3f];
  }
  return out;
}

export function base64Decode(text: string): Uint8Array {
  const clean = text.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 === 1) {
    throw new FourDSerializationError("Invalid base64 data");
  }
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const n =
      (BASE64.indexOf(clean[i] ?? "A") << 18) |
      (BASE64.indexOf(clean[i + 1] ?? "A") << 12) |
      ((BASE64.indexOf(clean[i + 2] ?? "A") & 0x3f) << 6) |
      (BASE64.indexOf(clean[i + 3] ?? "A") & 0x3f);
    out.push((n >> 16) & 0xff);
    if (i + 2 < clean.length - padding) out.push((n >> 8) & 0xff);
    if (i + 3 < clean.length - padding) out.push(n & 0xff);
  }
  return Uint8Array.from(out);
}

/** Deferred binary, image or relation descriptor returned by 4D. */
export class DeferredBlob {
  readonly uri: string;
  readonly image: boolean;
  readonly raw: Record<string, unknown>;

  constructor(descriptor: { uri: string; image?: boolean; [key: string]: unknown } | Record<string, unknown>) {
    const uri = (descriptor as Record<string, unknown>).uri;
    if (typeof uri !== "string" || !uri) {
      throw new FourDSerializationError("Deferred descriptor is missing a URI");
    }
    this.uri = uri;
    this.image = (descriptor as Record<string, unknown>).image === true;
    this.raw = { ...(descriptor as Record<string, unknown>) };
  }

  toJSON(): Record<string, unknown> {
    return { __deferred: { ...this.raw } };
  }
}

export interface DeferredReference {
  __deferred: { uri: string; image?: boolean; [key: string]: unknown };
}

export function isDeferredReference(value: unknown): value is DeferredReference {
  if (!value || typeof value !== "object") return false;
  const deferred = (value as Record<string, unknown>).__deferred;
  return !!deferred && typeof deferred === "object" && typeof (deferred as Record<string, unknown>).uri === "string";
}

/**
 * Convert a JavaScript value into JSON-compatible 4D wire data. Unknown
 * objects are rejected rather than silently becoming "[object Object]".
 */
export function toWireValue(value: unknown): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new FourDSerializationError("Non-finite numbers cannot be sent to 4D");
    return value;
  }
  if (value instanceof Date) return formatFourDDate(value);
  if (value instanceof FourDDuration) return value.toWire();
  if (value instanceof DeferredBlob) return value.toJSON();
  if (value instanceof Uint8Array) return { __base64: base64Encode(value) };
  if (value instanceof ArrayBuffer) return { __base64: base64Encode(new Uint8Array(value)) };
  if (Array.isArray(value)) return value.map((item) => toWireValue(item));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item === undefined) continue;
      out[key] = toWireValue(item);
    }
    return out;
  }
  throw new FourDSerializationError(`Unsupported value type: ${typeof value}`);
}

/** Convert query parameter values without mutating the caller's objects. */
export function serializeQueryValue(value: unknown): string {
  if (value === null) return "null";
  if (value instanceof Date) return JSON.stringify(formatFourDDate(value));
  if (value instanceof FourDDuration) return String(value.seconds);
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(toWireValue(value));
  } catch (error) {
    throw error instanceof FourDSerializationError
      ? error
      : new FourDSerializationError("Unable to serialize query value", { cause: error });
  }
}

export function cloneJsonValue<T>(value: T): T {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Clone entity attributes without losing Date/Uint8Array values. */
export function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Uint8Array) return new Uint8Array(value) as T;
  if (Array.isArray(value)) return value.map((item) => cloneValue(item)) as T;
  if (value instanceof FourDDuration) return new FourDDuration(value.seconds) as T;
  if (value instanceof DeferredBlob) return new DeferredBlob({ ...value.raw }) as T;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] = cloneValue(item);
  }
  return out as T;
}
