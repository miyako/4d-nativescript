# Vanilla NativeScript example

This is source-level sample code, not a checked-in NativeScript platform build. It demonstrates the intended flow:

1. `FourD.connect()` with Force Login and secure persistence.
2. Login and catalog-backed typed DataClass access.
3. Cached list and detail loading.
4. Editing an entity through the offline outbox.
5. Replaying on reconnect/foreground through the NativeScript lifecycle hook.
6. Displaying typed errors and conflicts.

## Wiring

The example expects the application to inject an async SQLite driver on device. This repository intentionally does not bundle a NativeScript SQLite package: add the driver adapter for the SQLite package and NativeScript version you support. The Node driver (`@miyako/4d-offline/node`) is only for tests/tooling.

```ts
// Example adapter boundary; replace with your device SQLite implementation.
import type { SqliteDriver } from "@miyako/4d-offline";
const driver: SqliteDriver = createYourNativeSqliteDriver("app.sqlite");
```

Run inside a NativeScript project with `nativescript-4d` and `@miyako/4d-offline` linked or installed. The files here are illustrative and are not part of the pnpm workspace CI.
