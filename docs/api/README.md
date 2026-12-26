# API reference

The typed API is the published declaration set in `packages/*/dist/*.d.ts` after `pnpm build`. It is intentionally not duplicated as hand-written markdown, which would drift from the implementation.

Entry points:

- `@miyako/4d-core` — client, auth, catalog, DataClass/query, entity, entity set, functions, raw REST, upload/download, errors.
- `nativescript-4d` — `FourD.connect`, transport, secure persistence, lifecycle, connectivity, Observable bindings and file helpers.
- `@miyako/4d-offline` — database, cache, outbox and sync classes; Node driver at `@miyako/4d-offline/node`.
- `@miyako/4d-codegen` — `generate`, writers, seed export, Node fetch transport and the `4d-codegen` CLI.

See the [`docs/guides`](../../guides/getting-started.md) for task-oriented examples and the [compatibility ledger](../protocol/compatibility.md) for protocol limits.
