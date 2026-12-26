# @miyako/4d-core

Environment-neutral 4D REST/ORDA protocol client. It contains no NativeScript, Node, SQLite or UI runtime imports; callers inject a `FourDTransport`, optional `CookieStore`, optional `SessionPersistence` and an error mapper.

Highlights:

- URI builder with 4D query syntax, strict origin checks and traversal rejection
- immutable request options, typed errors with redacted diagnostics
- auth profiles (`guest`, `forceLogin`, `directory`, `custom`), cookie management and one-shot re-authentication for safe GETs
- catalog discovery, query builder/page access, entity CRUD with `__STAMP` optimistic locking, relations, entity sets and functions at every scope
- raw REST, uploads/downloads and context forks

See the [root README](../../README.md) and [guides](../../docs/guides/getting-started.md). The implementation is tested with fake transports; real-server verification is tracked in the [compatibility ledger](../../docs/protocol/compatibility.md).

```bash
pnpm --filter @miyako/4d-core build
```
