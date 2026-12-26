import { OfflineCache, type OfflineCacheDefaults } from "./cache/cache.js";
import { OfflineDatabase, type OfflineDatabaseOptions } from "./database/offline-database.js";
import { OfflineOutbox } from "./outbox/outbox.js";
import { OfflineSync } from "./sync/sync.js";

export interface OfflineClientOptions extends OfflineDatabaseOptions {
  cache?: OfflineCacheDefaults;
}

/**
 * Convenience facade over the four offline services. Applications may also
 * construct the database, cache, outbox and sync classes independently.
 */
export class OfflineClient {
  readonly database: OfflineDatabase;
  readonly cache: OfflineCache;
  readonly outbox: OfflineOutbox;
  readonly sync: OfflineSync;

  constructor(options: OfflineClientOptions) {
    this.database = new OfflineDatabase(options);
    this.cache = new OfflineCache(this.database, options.cache);
    this.outbox = new OfflineOutbox(this.database);
    this.sync = new OfflineSync(this.database);
  }

  initialize(): Promise<void> {
    return this.database.initialize();
  }

  close(): Promise<void> {
    return this.database.close();
  }
}

export function createOffline(options: OfflineClientOptions): OfflineClient {
  return new OfflineClient(options);
}
