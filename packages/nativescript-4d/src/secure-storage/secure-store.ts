/**
 * Minimal persistence contract used by the NativeScript adapter. Keys are
 * composed and namespaced by callers; storage is never used for passwords.
 */
export interface SecureStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  clear(): Promise<void>;
}

export class MemorySecureStore implements SecureStore {
  private readonly values = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.values.has(key) ? this.values.get(key)! : null;
  }

  async set(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }

  async remove(key: string): Promise<void> {
    this.values.delete(key);
  }

  async clear(): Promise<void> {
    this.values.clear();
  }
}

interface NativeSecureStorage {
  get(options: { key: string }): Promise<unknown>;
  set(options: { key: string; value: string }): Promise<boolean>;
  remove(options: { key: string }): Promise<boolean>;
  removeAll(options?: { service?: string }): Promise<boolean>;
}

export interface SecureStorageAdapterOptions {
  /** A keychain service / Android alias namespace. */
  service?: string;
  /** iOS keychain access group, when the application uses one. */
  accessGroup?: string;
  /** Inject a compatible SecureStorage instance (useful for tests). */
  storage?: NativeSecureStorage;
}

/**
 * Adapter for `@nativescript/secure-storage`. The peer is loaded lazily so the
 * base package can still be bundled by applications that choose memory-only
 * persistence.
 */
export function createSecureStorageAdapter(options: SecureStorageAdapterOptions = {}): SecureStore {
  let storagePromise: Promise<NativeSecureStorage> | undefined;
  const getStorage = (): Promise<NativeSecureStorage> => {
    if (options.storage) return Promise.resolve(options.storage);
    storagePromise ??= import("@nativescript/secure-storage").then((module) => {
      const ctor = (module as unknown as { SecureStorage?: new () => NativeSecureStorage }).SecureStorage;
      if (!ctor) {
        throw new Error(
          "@nativescript/secure-storage did not export SecureStorage. Install the optional peer to use secure persistence.",
        );
      }
      return new ctor();
    });
    return storagePromise;
  };

  return {
    async get(key) {
      const storage = await getStorage();
      const value = await storage.get({
        key,
        ...(options.service ? { service: options.service } : {}),
        ...(options.accessGroup ? { accessGroup: options.accessGroup } : {}),
      });
      return value === undefined || value === null ? null : String(value);
    },
    async set(key, value) {
      const storage = await getStorage();
      const ok = await storage.set({
        key,
        value,
        ...(options.service ? { service: options.service } : {}),
        ...(options.accessGroup ? { accessGroup: options.accessGroup } : {}),
      });
      if (ok === false) throw new Error("Secure storage refused the value");
    },
    async remove(key) {
      const storage = await getStorage();
      await storage.remove({
        key,
        ...(options.service ? { service: options.service } : {}),
        ...(options.accessGroup ? { accessGroup: options.accessGroup } : {}),
      });
    },
    async clear() {
      const storage = await getStorage();
      await storage.removeAll(options.service ? { service: options.service } : {});
    },
  };
}
