import type { CoreRequester } from "../client/requester.js";
import { FourDError } from "../errors/errors.js";
import type {
  AttributeMetadata,
  DataClassMetadata,
  FourDCatalog,
  FunctionMetadata,
  SingletonMetadata,
} from "../types.js";

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`).join(",")}}`;
}

/** Deterministic non-cryptographic catalog fingerprint (two 32-bit FNV lanes). */
export function hashCatalog(raw: unknown): string {
  const text = stableStringify(raw);
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ (code + index), 0x85ebca6b) >>> 0;
  }
  return `${a.toString(16).padStart(8, "0")}${b.toString(16).padStart(8, "0")}`;
}

export function normalizeAttributes(value: unknown): AttributeMetadata[] {
  if (!Array.isArray(value)) return [];
  const attributes: AttributeMetadata[] = [];
  for (const item of value) {
    if (!isObject(item)) continue;
    const name = typeof item.name === "string" ? item.name : typeof item.__name === "string" ? item.__name : undefined;
    if (!name) continue;
    const attribute: AttributeMetadata = { ...item, name };
    const type = item.type ?? item.kind ?? item.fieldType;
    if (typeof type === "string") attribute.type = type;
    if (item.readOnly === true || item.readonly === true) attribute.readOnly = true;
    if (item.calculated === true) attribute.calculated = true;
    if (item.alias === true) attribute.alias = true;
    if (item.primaryKey === true || item.primary === true) attribute.primaryKey = true;
    if (typeof item.relatedDataClass === "string") attribute.relatedDataClass = item.relatedDataClass;
    attributes.push(attribute);
  }
  return attributes;
}

function normalizeMethods(value: unknown): FunctionMetadata[] {
  if (!Array.isArray(value)) return [];
  const output: FunctionMetadata[] = [];
  for (const item of value) {
    if (typeof item === "string") output.push({ name: item });
    else if (isObject(item) && typeof item.name === "string") output.push({ ...item, name: item.name });
  }
  return output;
}

function normalizeDataClass(item: Record<string, unknown>): DataClassMetadata | null {
  const name =
    typeof item.name === "string"
      ? item.name
      : typeof item.dataClassName === "string"
        ? item.dataClassName
        : typeof item.className === "string"
          ? item.className
          : undefined;
  if (!name) return null;
  const attributes = normalizeAttributes(item.attributes ?? item.attribute);
  const primaryKey =
    typeof item.primaryKey === "string"
      ? item.primaryKey
      : attributes.find((attribute) => attribute.primaryKey)?.name;
  const normalized: DataClassMetadata = {
    ...item,
    name,
    attributes,
  };
  if (primaryKey !== undefined) normalized.primaryKey = primaryKey;
  if (typeof item.uri === "string") normalized.uri = item.uri;
  if (typeof item.dataURI === "string") normalized.dataURI = item.dataURI;
  const methods = normalizeMethods(item.methods ?? item.functions);
  if (methods.length > 0 || item.methods !== undefined) normalized.methods = methods;
  return normalized;
}

function normalizeSingleton(item: Record<string, unknown>): SingletonMetadata | null {
  const name = typeof item.name === "string" ? item.name : typeof item.singletonName === "string" ? item.singletonName : undefined;
  if (!name) return null;
  const attributes = normalizeAttributes(item.attributes ?? item.attribute);
  const normalized: SingletonMetadata = { ...item, name, attributes };
  if (typeof item.uri === "string") normalized.uri = item.uri;
  const methods = normalizeMethods(item.methods ?? item.functions);
  if (methods.length > 0 || item.methods !== undefined) normalized.methods = methods;
  return normalized;
}

function normalizeClassCollection(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw.filter(isObject);
  if (!isObject(raw)) return [];
  return Object.entries(raw)
    .filter(([, value]) => isObject(value))
    .map(([name, value]) => ({ name, ...(value as Record<string, unknown>) }));
}

/** Normalize the two catalog response shapes without discarding unknown keys. */
export function normalizeCatalog(raw: unknown, fetchedAt: number = Date.now()): FourDCatalog {
  if (!isObject(raw)) {
    throw new FourDError("protocol", "Catalog response must be a JSON object");
  }
  const classSource = raw.dataclasses ?? raw.dataClasses ?? raw.classes ?? raw.dataClasses;
  const dataClasses = normalizeClassCollection(classSource)
    .map((item) => normalizeDataClass(item))
    .filter((item): item is DataClassMetadata => item !== null);
  const singletonSource = raw.singletons ?? raw.singleton;
  const singletons = normalizeClassCollection(singletonSource)
    .map((item) => normalizeSingleton(item))
    .filter((item): item is SingletonMetadata => item !== null);
  const uniqIdValue = raw.uniqId ?? raw.uniqueId ?? raw.__UNIQID ?? raw.uniqID;
  const versionValue = raw.version ?? raw.serverVersion;
  const catalog: FourDCatalog = {
    dataClasses,
    raw,
    fetchedAt,
    hash: hashCatalog(raw),
  };
  if (typeof uniqIdValue === "string") catalog.uniqId = uniqIdValue;
  if (typeof versionValue === "string") catalog.version = versionValue;
  if (singletons.length > 0 || singletonSource !== undefined) catalog.singletons = singletons;
  return catalog;
}

export interface CatalogClientOptions {
  /** Cache freshness window. Zero means manual refresh only. Default 5 min. */
  cacheTtlMs?: number;
  onInvalidate?: (catalog: FourDCatalog, previousHash: string) => void;
  onChange?: (catalog: FourDCatalog) => void;
}

/** Raw and normalized catalog access with memory caching and hash invalidation. */
export class CatalogClient {
  private catalog?: FourDCatalog;
  private inflight?: Promise<FourDCatalog>;
  private readonly cacheTtlMs: number;
  private changed = false;

  constructor(private readonly requester: CoreRequester, private readonly options: CatalogClientOptions = {}) {
    this.cacheTtlMs = options.cacheTtlMs ?? 5 * 60 * 1000;
  }

  get current(): FourDCatalog | undefined {
    return this.catalog;
  }

  get dataClasses(): readonly DataClassMetadata[] {
    return this.catalog?.dataClasses ?? [];
  }

  get singletons(): readonly SingletonMetadata[] {
    return this.catalog?.singletons ?? [];
  }

  /** True when the last refresh changed the catalog fingerprint. */
  get wasInvalidated(): boolean {
    return this.changed;
  }

  async load(options: { force?: boolean } = {}): Promise<FourDCatalog> {
    if (!options.force && this.catalog && this.cacheTtlMs > 0 && Date.now() - this.catalog.fetchedAt < this.cacheTtlMs) {
      return this.catalog;
    }
    return this.fetch("all");
  }

  refresh(): Promise<FourDCatalog> {
    return this.fetch("all");
  }

  /** Fetch `$catalog` (without `$all`) as a distinct operation. */
  async loadBasic(options: { force?: boolean } = {}): Promise<FourDCatalog> {
    if (!options.force && this.catalog && this.cacheTtlMs > 0 && Date.now() - this.catalog.fetchedAt < this.cacheTtlMs) {
      return this.catalog;
    }
    return this.fetch("basic");
  }

  invalidate(): void {
    this.catalog = undefined;
    this.changed = true;
  }

  private fetch(kind: "all" | "basic"): Promise<FourDCatalog> {
    if (this.inflight) return this.inflight;
    const url = kind === "all" ? this.requester.uri.catalogAll() : this.requester.uri.catalog();
    const flight = this.requester
      .request<unknown>("GET", url, { operation: `catalog:${kind}` })
      .then((response) => {
        const next = normalizeCatalog(response.data, Date.now());
        const previous = this.catalog?.hash;
        this.catalog = next;
        this.changed = previous !== undefined && previous !== next.hash;
        if (previous !== undefined && previous !== next.hash) {
          this.options.onInvalidate?.(next, previous);
        }
        this.options.onChange?.(next);
        return next;
      })
      .finally(() => {
        this.inflight = undefined;
      });
    this.inflight = flight;
    return flight;
  }

  getClass(name: string): DataClassMetadata | undefined {
    return this.catalog?.dataClasses.find((item) => item.name === name);
  }

  getSingleton(name: string): SingletonMetadata | undefined {
    return this.catalog?.singletons?.find((item) => item.name === name);
  }

  /** Read-only attribute names from cached metadata. */
  readOnlyAttributes(dataClass: string): ReadonlySet<string> {
    const metadata = this.getClass(dataClass);
    const names = new Set<string>();
    for (const attribute of metadata?.attributes ?? []) {
      if (attribute.readOnly === true || attribute.calculated === true || attribute.alias === true) {
        names.add(attribute.name);
      }
    }
    return names;
  }

  requireClass(name: string): DataClassMetadata {
    const metadata = this.getClass(name);
    if (!metadata) throw new FourDError("not-found", `DataClass "${name}" is not present in the catalog`);
    return metadata;
  }
}
