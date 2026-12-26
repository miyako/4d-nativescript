import { FourDValidationError } from "../errors/errors.js";

export interface QueryParameterValue {
  value: string | number | boolean | readonly string[] | undefined;
}

export interface UriBuilderOptions {
  allowInsecureHttp?: boolean;
  restPath?: string;
}

const ABSOLUTE_URL = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

function encodeComponent(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeSegment(segment: string, what = "segment"): string {
  if (typeof segment !== "string" || segment.length === 0) {
    throw new FourDValidationError(`Invalid ${what}: must be a non-empty string`);
  }
  if (segment === "." || segment === ".." || /[\\/\0]/.test(segment) || /%2f|%5c/i.test(segment)) {
    throw new FourDValidationError(`Invalid ${what}: path separators and traversal are not allowed`);
  }
  if (ABSOLUTE_URL.test(segment) || segment.startsWith("//") || segment.includes("://")) {
    throw new FourDValidationError(`Invalid ${what}: absolute URLs are not allowed`);
  }
  if (segment.startsWith("$")) return `$${encodeComponent(segment.slice(1))}`;
  return encodeComponent(segment);
}

export function normalizeBaseUrl(baseUrl: string, allowInsecureHttp = false): string {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new FourDValidationError(`Invalid baseUrl: ${String(baseUrl)}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new FourDValidationError("baseUrl must use http or https");
  }
  if (parsed.protocol === "http:" && !allowInsecureHttp) {
    throw new FourDValidationError("baseUrl must use HTTPS unless allowInsecureHttp is explicitly enabled");
  }
  if (parsed.username || parsed.password) {
    throw new FourDValidationError("baseUrl must not embed credentials");
  }
  if (parsed.search || parsed.hash) {
    throw new FourDValidationError("baseUrl must not contain a query string or fragment");
  }
  let pathname = parsed.pathname.replace(/\/+$/, "");
  if (pathname === "/") pathname = "";
  if (/(^|\/)\.{1,2}(\/|$)|%2e%2e/i.test(pathname)) {
    throw new FourDValidationError("baseUrl path must not contain traversal segments");
  }
  return `${parsed.origin}${pathname}`;
}

function normalizeRestPath(restPath: string | undefined): string {
  const raw = (restPath ?? "/rest").trim();
  if (raw === "" || raw === "/") return "";
  let path = raw.startsWith("/") ? raw : `/${raw}`;
  path = path.replace(/\/+$/, "");
  if (/(^|\/)\.{1,2}(\/|$)/.test(path)) {
    throw new FourDValidationError("restPath must not contain traversal segments");
  }
  return path;
}

/** Single authority for constructing every REST URL in the SDK. */
export class UriBuilder {
  readonly baseUrl: string;
  readonly restPath: string;
  readonly origin: string;

  constructor(baseUrl: string, options: UriBuilderOptions = {}) {
    this.baseUrl = normalizeBaseUrl(baseUrl, options.allowInsecureHttp ?? false);
    this.restPath = normalizeRestPath(options.restPath);
    this.origin = new URL(this.baseUrl).origin;
  }

  private rest(): string {
    return `${this.baseUrl}${this.restPath}`;
  }

  private segmentPath(...segments: string[]): string {
    return `${this.rest()}/${segments.map((segment) => encodeSegment(segment)).join("/")}`;
  }

  catalog(): string {
    return this.segmentPath("$catalog");
  }

  catalogAll(): string {
    return this.segmentPath("$catalog", "$all");
  }

  catalogDataClass(name: string): string {
    return this.segmentPath("$catalog", name);
  }

  catalogFunction(name: string): string {
    return this.segmentPath("$catalog", name);
  }

  dataClass(name: string): string {
    return this.segmentPath(name);
  }

  entity(name: string, key: string | number): string {
    encodeSegment(name, "dataclass name");
    return `${this.rest()}/${encodeComponent(name)}(${this.encodeKey(key)})`;
  }

  dataClassAttribute(name: string, key: string | number, attribute: string): string {
    return `${this.entity(name, key)}/${encodeSegment(attribute, "attribute name")}`;
  }

  dataClassFunction(name: string, functionName: string): string {
    return this.segmentPath(name, functionName);
  }

  entityFunction(name: string, key: string | number, functionName: string): string {
    return `${this.entity(name, key)}/${encodeSegment(functionName, "function name")}`;
  }

  entitySet(name: string, id: string): string {
    return this.segmentPath(name, "$entityset", id);
  }

  entitySetRelease(): string {
    // The endpoint is global; the entity-set identifier is sent in the body.
    return this.segmentPath("$entityset", "$release");
  }

  entitySetFunction(name: string, id: string, functionName: string): string {
    return `${this.entitySet(name, id)}/${encodeSegment(functionName, "function name")}`;
  }

  singleton(name: string): string {
    return this.segmentPath("$singleton", name);
  }

  singletonFunction(singletonName: string, functionName: string): string {
    return `${this.singleton(singletonName)}/${encodeSegment(functionName, "function name")}`;
  }

  upload(): string {
    return this.segmentPath("$upload");
  }

  directoryLogin(): string {
    return this.segmentPath("$directory", "login");
  }

  directoryLogout(): string {
    return this.segmentPath("$directory", "logout");
  }

  private encodeKey(key: string | number): string {
    if (typeof key === "number") {
      if (!Number.isFinite(key)) throw new FourDValidationError("Entity key must be finite");
      return encodeComponent(String(key));
    }
    if (key === "") throw new FourDValidationError("Entity key must not be empty");
    return encodeSegment(key, "entity key");
  }

  /**
   * Append query parameters to a URL. Existing parameters are kept unless the
   * same name is replaced explicitly. `$` prefixes are preserved literally and
   * array values are repeated only when the caller opts in.
   */
  withQuery(
    pathOrUrl: string,
    params: Record<string, string | number | boolean | readonly string[] | undefined>,
    options: { repeated?: boolean } = {},
  ): string {
    const base = this.resolveResource(pathOrUrl);
    if (base.includes("#")) throw new FourDValidationError("Resource URI must not contain a fragment");
    const queryIndex = base.indexOf("?");
    const path = queryIndex >= 0 ? base.slice(0, queryIndex) : base;
    const existing = queryIndex >= 0 ? base.slice(queryIndex + 1).split("&").filter(Boolean) : [];
    const replaced = new Set<string>();
    const added: string[] = [];
    for (const [name, value] of Object.entries(params)) {
      if (value === undefined) continue;
      if (!name) throw new FourDValidationError("Query parameter name must not be empty");
      replaced.add(name);
      const encodedName = name.startsWith("$") ? `$${encodeComponent(name.slice(1))}` : encodeComponent(name);
      if (Array.isArray(value)) {
        if (!options.repeated) {
          throw new FourDValidationError(`Repeated query parameter "${name}" is not enabled for this endpoint`);
        }
        for (const item of value) added.push(`${encodedName}=${encodeComponent(String(item))}`);
      } else {
        added.push(`${encodedName}=${encodeComponent(String(value))}`);
      }
    }
    const kept = existing.filter((part) => {
      const rawName = part.split("=")[0] ?? "";
      try {
        return !replaced.has(decodeURIComponent(rawName));
      } catch {
        return true;
      }
    });
    const combined = [...kept, ...added];
    return combined.length > 0 ? `${path}?${combined.join("&")}` : path;
  }

  /**
   * Resolve a REST resource. Absolute URLs must have the configured origin;
   * protocol-relative URLs are rejected. A leading slash is interpreted as
   * relative to the REST root, matching the raw REST escape hatch.
   */
  resolveResource(pathOrUrl: string): string {
    if (ABSOLUTE_URL.test(pathOrUrl)) {
      let candidate: URL;
      try {
        candidate = new URL(pathOrUrl);
      } catch {
        throw new FourDValidationError("Invalid resource URI");
      }
      if (candidate.origin !== this.origin) {
        throw new FourDValidationError("Resource URI must stay on the configured server origin");
      }
      if (candidate.username || candidate.password) {
        throw new FourDValidationError("Resource URI must not embed credentials");
      }
      return `${candidate.origin}${candidate.pathname}${candidate.search}`;
    }
    if (pathOrUrl.startsWith("//")) throw new FourDValidationError("Protocol-relative URIs are not allowed");
    if (pathOrUrl.startsWith("/")) {
      if (this.restPath && (pathOrUrl === this.restPath || pathOrUrl.startsWith(`${this.restPath}/`) || pathOrUrl.startsWith(`${this.restPath}?`))) {
        return `${this.baseUrl}${pathOrUrl}`;
      }
      return `${this.baseUrl}${this.restPath}${pathOrUrl}`;
    }
    return `${this.rest()}/${pathOrUrl}`;
  }

  /**
   * Resolve a server-returned entity/function URI. Unlike the raw REST helper,
   * this requires the URI to point inside the configured REST endpoint.
   */
  resolveRestUri(pathOrUrl: string): string {
    const resolved = this.resolveResource(pathOrUrl);
    const parsed = new URL(resolved);
    const restPrefix = `${this.baseUrl}${this.restPath}`;
    const withoutQuery = `${parsed.origin}${parsed.pathname}`;
    if (withoutQuery !== restPrefix && !withoutQuery.startsWith(`${restPrefix}/`)) {
      throw new FourDValidationError("Resource URI is not inside the configured REST endpoint");
    }
    return resolved;
  }
}
