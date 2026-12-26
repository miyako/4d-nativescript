# ADR 001: Package boundaries

## Decision

The protocol lives in `@miyako/4d-core`. NativeScript, SQLite and Node code are adapters (`nativescript-4d`, `@miyako/4d-offline`, `@miyako/4d-codegen`). Core accepts transports, cookie stores and session stores through interfaces and never imports a platform runtime.

## Consequences

- Core can be unit-tested with fake transports and shared with future clients.
- The offline package depends on core types but its main entry point cannot import SQLite. A Node driver is exported from a separate subpath.
- Codegen is Node-only and produces ordinary TypeScript that imports core, not a runtime dependency on the generator.
- NativeScript-specific lifecycle code may import `@nativescript/core`; it must not leak into core.
