/** RFC 6265-style cookie storage used by the SDK. No platform globals. */

export interface StoredCookie {
  name: string;
  value: string;
  /** Lower-case host or domain. */
  domain: string;
  path: string;
  expiresAt?: number;
  secure: boolean;
  httpOnly: boolean;
  sameSite?: "Strict" | "Lax" | "None";
  /** True when no Domain attribute was supplied. */
  hostOnly: boolean;
}

export interface CookieStore {
  getCookies(origin: string): Promise<StoredCookie[]>;
  setCookies(origin: string, setCookie: string[]): Promise<void>;
  clear(origin: string): Promise<void>;
}

export interface SessionSnapshot {
  version: 1;
  state: "anonymous" | "authenticating" | "authenticated" | "pendingVerification" | "expired" | "forbidden";
  userId?: string;
  username?: string;
  email?: string;
  privileges?: string[];
  authenticatedAt?: string;
  expiresAt?: string;
  serverUniqId?: string;
  catalogHash?: string;
}

export interface SessionPersistence {
  load(serverId: string, userPartition: string): Promise<SessionSnapshot | null>;
  save(serverId: string, userPartition: string, value: SessionSnapshot): Promise<void>;
  clear(serverId: string, userPartition: string): Promise<void>;
}

function parseOrigin(origin: string): URL {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new TypeError(`Invalid cookie origin: ${origin}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new TypeError("Cookie origin must use http or https");
  }
  return url;
}

function defaultPath(pathname: string): string {
  if (!pathname.startsWith("/")) return "/";
  const last = pathname.lastIndexOf("/");
  return last <= 0 ? "/" : pathname.slice(0, last);
}

function sanitizePath(path: string | undefined): string {
  if (!path || !path.startsWith("/")) return "/";
  return path;
}

/** Parse one Set-Cookie header. Invalid input returns null, never a throw. */
export function parseSetCookie(header: string, origin: string, now: number = Date.now()): StoredCookie | null {
  if (typeof header !== "string") return null;
  const parts = header.split(";");
  const pair = parts.shift()?.trim();
  if (!pair) return null;
  const equals = pair.indexOf("=");
  if (equals <= 0) return null;
  const name = pair.slice(0, equals).trim();
  const value = pair.slice(equals + 1).trim();
  if (!name || /[\s,;]/.test(name)) return null;

  let parsedOrigin: URL;
  try {
    parsedOrigin = parseOrigin(origin);
  } catch {
    return null;
  }

  let domain: string | undefined;
  let hostOnly = true;
  let path: string | undefined;
  let expiresAt: number | undefined;
  let maxAge: number | undefined;
  let secure = false;
  let httpOnly = false;
  let sameSite: StoredCookie["sameSite"];

  for (const raw of parts) {
    const attr = raw.trim();
    if (!attr) continue;
    const eq = attr.indexOf("=");
    const key = (eq >= 0 ? attr.slice(0, eq) : attr).trim().toLowerCase();
    const attrValue = eq >= 0 ? attr.slice(eq + 1).trim() : "";
    switch (key) {
      case "domain": {
        const normalized = attrValue.replace(/^\./, "").toLowerCase();
        if (!normalized) break;
        const host = parsedOrigin.hostname.toLowerCase();
        if (host !== normalized && !host.endsWith(`.${normalized}`)) return null;
        domain = normalized;
        hostOnly = false;
        break;
      }
      case "path":
        path = sanitizePath(attrValue);
        break;
      case "expires": {
        const parsed = Date.parse(attrValue);
        if (Number.isFinite(parsed)) expiresAt = parsed;
        break;
      }
      case "max-age": {
        if (/^-?\d+$/.test(attrValue)) maxAge = Number.parseInt(attrValue, 10);
        break;
      }
      case "secure":
        secure = true;
        break;
      case "httponly":
        httpOnly = true;
        break;
      case "samesite": {
        const lower = attrValue.toLowerCase();
        if (lower === "strict") sameSite = "Strict";
        else if (lower === "lax") sameSite = "Lax";
        else if (lower === "none") sameSite = "None";
        break;
      }
      default:
        break;
    }
  }

  if (maxAge !== undefined) expiresAt = now + maxAge * 1000;
  const effectiveDomain = domain ?? parsedOrigin.hostname.toLowerCase();
  return {
    name,
    value,
    domain: effectiveDomain,
    path: path ?? defaultPath(parsedOrigin.pathname),
    expiresAt,
    secure,
    httpOnly,
    sameSite,
    hostOnly,
  };
}

function domainMatches(host: string, cookie: StoredCookie): boolean {
  if (cookie.hostOnly) return host === cookie.domain;
  return host === cookie.domain || host.endsWith(`.${cookie.domain}`);
}

function pathMatches(pathname: string, cookiePath: string): boolean {
  if (pathname === cookiePath) return true;
  if (!pathname.startsWith(cookiePath)) return false;
  return cookiePath.endsWith("/") || pathname[cookiePath.length] === "/";
}

/** Cookies applicable to a concrete request URL. */
export function selectCookies(cookies: readonly StoredCookie[], url: string, now: number = Date.now()): StoredCookie[] {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return [];
  }
  const host = target.hostname.toLowerCase();
  return cookies.filter((cookie) => {
    if (cookie.expiresAt !== undefined && cookie.expiresAt <= now) return false;
    if (cookie.secure && target.protocol !== "https:") return false;
    if (!domainMatches(host, cookie)) return false;
    return pathMatches(target.pathname, cookie.path);
  });
}

/** Build a Cookie request header. Returns undefined when no cookies apply. */
export function cookieHeaderFor(store: CookieStore, url: string, now: number = Date.now()): Promise<string | undefined> {
  const origin = new URL(url).origin;
  return store.getCookies(origin).then((cookies) => {
    const selected = selectCookies(cookies, url, now);
    if (selected.length === 0) return undefined;
    return selected.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
  });
}

function key(cookie: Pick<StoredCookie, "name" | "domain" | "path">): string {
  return `${cookie.name}\u0000${cookie.domain}\u0000${cookie.path}`;
}

/**
 * Deterministic memory-only cookie jar. Instances never share state. Callers
 * that need persistence inject a secure CookieStore implementation instead.
 */
export class MemoryCookieStore implements CookieStore {
  private readonly buckets = new Map<string, Map<string, StoredCookie>>();
  private readonly clock: () => number;

  constructor(clock: () => number = Date.now) {
    this.clock = clock;
  }

  async getCookies(origin: string): Promise<StoredCookie[]> {
    const normalized = parseOrigin(origin).origin;
    const bucket = this.buckets.get(normalized);
    if (!bucket) return [];
    const now = this.clock();
    for (const [mapKey, cookie] of bucket) {
      if (cookie.expiresAt !== undefined && cookie.expiresAt <= now) bucket.delete(mapKey);
    }
    return [...bucket.values()].map((cookie) => ({ ...cookie }));
  }

  async setCookies(origin: string, setCookie: string[]): Promise<void> {
    const normalized = parseOrigin(origin).origin;
    let bucket = this.buckets.get(normalized);
    if (!bucket) {
      bucket = new Map();
      this.buckets.set(normalized, bucket);
    }
    const now = this.clock();
    for (const header of setCookie) {
      const cookie = parseSetCookie(header, normalized, now);
      if (!cookie) continue;
      const cookieKey = key(cookie);
      if (cookie.expiresAt !== undefined && cookie.expiresAt <= now) bucket.delete(cookieKey);
      else bucket.set(cookieKey, cookie);
    }
  }

  async clear(origin: string): Promise<void> {
    this.buckets.delete(parseOrigin(origin).origin);
  }

  /** Adapter hook for a secure persistent cookie store. */
  exportSnapshot(): Record<string, StoredCookie[]> {
    const output: Record<string, StoredCookie[]> = {};
    for (const [origin, bucket] of this.buckets) {
      output[origin] = [...bucket.values()].map((cookie) => ({ ...cookie }));
    }
    return output;
  }

  importSnapshot(snapshot: CookieStoreSnapshot): void {
    if (!snapshot || snapshot.version !== 1 || !snapshot.origins) return;
    this.buckets.clear();
    for (const [origin, cookies] of Object.entries(snapshot.origins)) {
      const bucket = new Map<string, StoredCookie>();
      for (const cookie of cookies) bucket.set(key(cookie), { ...cookie });
      this.buckets.set(origin, bucket);
    }
  }
}

/** A JSON-serialisable representation of the jar for secure persistence. */
export interface CookieStoreSnapshot {
  version: 1;
  origins: Record<string, StoredCookie[]>;
}

export function snapshotCookieStore(store: CookieStore): Promise<CookieStoreSnapshot> {
  if (store instanceof MemoryCookieStore) {
    return Promise.resolve({ version: 1, origins: store.exportSnapshot() });
  }
  return Promise.resolve({ version: 1, origins: {} });
}

export class MemorySessionPersistence implements SessionPersistence {
  private readonly data = new Map<string, SessionSnapshot>();

  private key(serverId: string, userPartition: string): string {
    return `${serverId}\u0000${userPartition}`;
  }

  async load(serverId: string, userPartition: string): Promise<SessionSnapshot | null> {
    const value = this.data.get(this.key(serverId, userPartition));
    return value ? { ...value } : null;
  }

  async save(serverId: string, userPartition: string, value: SessionSnapshot): Promise<void> {
    this.data.set(this.key(serverId, userPartition), { ...value });
  }

  async clear(serverId: string, userPartition: string): Promise<void> {
    this.data.delete(this.key(serverId, userPartition));
  }
}
