# ADR 002: Protocol correctness over convenience

## Decision

- Do not guess function paths from catalog metadata; callers supply the explicit scope and name.
- Use `__KEY`/`__STAMP` as the concurrency contract and preserve server diagnostics in typed errors.
- Serialize dates, durations and blobs through explicit wire helpers rather than implicit object coercion.
- Treat session cookies and session metadata separately. Credentials are never persisted.
- Re-authenticate only safe GETs automatically. Writes require application action.

## Consequences

The SDK is predictable and can report unsupported server behavior instead of hiding it. More typing is required at call sites, and some convenience features wait for verified reference-server evidence.
