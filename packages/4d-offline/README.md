# @miyako/4d-offline

Offline storage for the 4D SDK. The main entry point uses an injected asynchronous `SqliteDriver`; it never imports a platform SQLite package. A Node `node:sqlite` driver is exposed only from `@miyako/4d-offline/node` for tests and tooling.

```ts
import { createOffline } from "@miyako/4d-offline";
import { NodeSqliteDriver } from "@miyako/4d-offline/node";

const offline = createOffline({
  driver: new NodeSqliteDriver("/path/to/app.sqlite"),
  serverId: "erp",
  userId: "ada",
  cache: { list: "staleWhileRevalidate", detail: "networkFirst" },
});
await offline.initialize();
```

See the [offline guide](../../docs/guides/offline.md) for cache policies, outbox guarantees, conflict resolution, sync scopes and deletion limits. [`examples/vanilla`](../../examples/vanilla/README.md) shows how an app wires these services to NativeScript lifecycle events.

```bash
pnpm --filter @miyako/4d-offline build
```
