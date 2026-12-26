import {
  MemoryCookieStore,
  type CookieStore,
  type CookieStoreSnapshot,
  type SessionPersistence,
  type SessionSnapshot,
  type StoredCookie,
} from "@miyako/4d-core";
import type { SecureStore } from "./secure-store.js";

function encoded(value: string): string {
  return encodeURIComponent(value);
}

function parseJson<T>(value: string | null): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

/** Durable cookie jar over an application-selected secure store. */
export class PersistentCookieStore implements CookieStore {
  private readonly memory = new MemoryCookieStore();
  private loadPromise?: Promise<void>;

  constructor(
    private readonly store: SecureStore,
    private readonly namespace = "nativescript-4d",
  ) {}

  private storageKey(origin: string): string {
    return `${this.namespace}:cookies:${encoded(origin)}`;
  }

  private ensureLoaded(origin: string): Promise<void> {
    this.loadPromise ??= (async () => {
      const snapshot = parseJson<{ version: 1; origins: Record<string, StoredCookie[]> }>(
        await this.store.get(this.storageKey(origin)),
      );
      if (snapshot?.version === 1 && snapshot.origins) {
        this.memory.importSnapshot(snapshot as CookieStoreSnapshot);
      }
    })();
    return this.loadPromise;
  }

  private async persist(origin: string): Promise<void> {
    const snapshot = this.memory.exportSnapshot();
    const cookies = snapshot[origin] ?? [];
    if (cookies.length === 0) {
      await this.store.remove(this.storageKey(origin));
      return;
    }
    await this.store.set(
      this.storageKey(origin),
      JSON.stringify({ version: 1, origins: { [origin]: cookies } }),
    );
  }

  async getCookies(origin: string): Promise<StoredCookie[]> {
    await this.ensureLoaded(origin);
    return this.memory.getCookies(origin);
  }

  async setCookies(origin: string, setCookie: string[]): Promise<void> {
    await this.ensureLoaded(origin);
    await this.memory.setCookies(origin, setCookie);
    await this.persist(origin);
  }

  async clear(origin: string): Promise<void> {
    await this.ensureLoaded(origin);
    await this.memory.clear(origin);
    await this.store.remove(this.storageKey(origin));
  }
}

/** Session state persistence partitioned by server and explicit user partition. */
export class SecureSessionPersistence implements SessionPersistence {
  constructor(
    private readonly store: SecureStore,
    private readonly namespace = "nativescript-4d",
  ) {}

  private storageKey(serverId: string, userPartition: string): string {
    return `${this.namespace}:session:${encoded(serverId)}:${encoded(userPartition)}`;
  }

  async load(serverId: string, userPartition: string): Promise<SessionSnapshot | null> {
    const snapshot = parseJson<SessionSnapshot>(await this.store.get(this.storageKey(serverId, userPartition)));
    return snapshot?.version === 1 ? snapshot : null;
  }

  async save(serverId: string, userPartition: string, value: SessionSnapshot): Promise<void> {
    await this.store.set(this.storageKey(serverId, userPartition), JSON.stringify(value));
  }

  async clear(serverId: string, userPartition: string): Promise<void> {
    await this.store.remove(this.storageKey(serverId, userPartition));
  }
}
