# 4D REST compatibility ledger

This is the source of truth for feature status. **No row is `verified`**: this workspace has no live 4D Server or iOS/Android device. All fixture files are hand-authored and marked synthetic. `provisional` means there is an implementation plus a fixture or unit test; it is not a compatibility guarantee. `unverified` means implemented without even a contract test. `unsupported` means deliberately not provided.

## Evidence environment

- SDK version: workspace `0.1.0`
- 4D version/build: **not recorded** (no server available)
- REST setting: **not recorded** (site-specific)
- Reference server: [skeleton](../../reference_server/README.md), not executed
- Tested platforms: Node `v26.13.1` unit tests only
- Fixture corpus: [fixtures/protocol](../../fixtures/protocol/README.md) — synthetic

## Feature ledger

| Feature | Status | Implementation | Fixture | Test | Known limitation |
| --- | --- | --- | --- | --- | --- |
| `$catalog` / `$catalog/$all` discovery | provisional | core catalog | `catalog-all.json` | core client/catalog unit tests | 4D version shape not captured |
| URL encoding and query syntax | provisional | URI builder | `query.json` | `uri-cookies.test.ts` | Server-specific `$params` semantics provisional |
| Cookie parsing, path/secure/expiry and origin isolation | provisional | cookie store | `session-expiry.json` | `uri-cookies.test.ts` | No real server `Set-Cookie` capture |
| Guest session | provisional | auth profiles | `catalog-all.json` | `client.test.ts` | Guest REST policy not live-tested |
| Force Login (`authentify`) | provisional | auth profiles | `auth-force-login.json`, `auth-refused.json` | `client.test.ts` | Success/refusal shapes are configurable but unverified live |
| Directory auth | unverified | auth profiles | none | none | Server directory policy must be verified |
| Custom auth | unverified | auth profiles | none | none | Application-defined |
| Session expiry and one-shot GET re-authentication | unverified | auth state machine | `session-expiry.json` | none against real 401 | POST/write retry deliberately not automatic |
| Query filters, `$params`, attributes, order, top/skip | provisional | DataClass/query builder | `query.json` | `client.test.ts` | Complex filters and server placeholders need live verification |
| Entity create/update/delete with `__KEY`/`__STAMP` | provisional | ORDA entities | `entity-crud.json` | `client.test.ts` | Server error codes not captured |
| Stale-stamp conflict | provisional | error mapping | `conflict-stale-stamp.json` | `error-mapping.test.ts`, `client.test.ts` | Code 2016 is provisional until verified |
| Entity-set create/page/release | provisional | core entity set | `entity-set.json` | `client.test.ts` | Release is `POST /rest/$entityset/$release` with the identifier in the body; TTL and legacy fallback unverified live |
| Functions at datastore/DataClass/entity/singleton scopes | provisional | function invoker | `functions.json` | `client.test.ts` (dataclass) | Other scopes and server allowlists not live-tested |
| Selection-scope functions | unverified | function invoker | `functions.json` | none | Requires an entity set |
| Relations and `$expand` | unverified | ORDA entities | none | none | Requires verified server relation metadata |
| Upload | unverified | upload client | `upload.json` | none | Multipart shape needs real server |
| Download / binary images | provisional | core transport/serialization | none | `serialization.test.ts` | Native platform file paths unverified |
| Locks / atomic operations | unsupported | — | — | — | No verified 4D REST contract found; callers must not assume these |
| `__GlobalStamp` / `__DeletedRecords` sync contract | unverified | offline scope API accepts caller contract | `global-stamp.json` | none | SDK never invents these fields |
| Offline schema/migrations and restart persistence | provisional | offline database | `seed.json` | `cache.test.ts` | Node SQLite only; device SQLite driver must be supplied |
| Cache policies | provisional | offline cache | `query.json` | `cache.test.ts` | In-flight dedupe is per process |
| Seed import | provisional | offline database | `seed.json` | `cache.test.ts` | Must use the correct catalog hash |
| Durable ordered outbox and local-key remap | provisional | offline outbox | `entity-crud.json` | `outbox.test.ts` | First failure stops replay |
| Unknown write outcomes / in-flight recovery | provisional | offline outbox | none | `outbox.test.ts` | Never auto-replayed |
| Conflict inspection and clientWins/serverWins/merge | provisional | offline outbox | `conflict-stale-stamp.json` | `outbox.test.ts` | Manual merge semantics are application-defined |
| Cursor commit + tombstones atomically | provisional | offline sync | `global-stamp.json` | `cache.test.ts` | Caller supplies cursor and reconciliation data |
| Catalog codegen and deterministic output | provisional | codegen | `catalog-all.json` | `generate.test.ts`, CLI compile test | Requires normalized catalog; Node-only |
| Seed export CLI | provisional | codegen CLI | `seed.json` | `generate.test.ts` (library) | Requires remote URL; not live-tested |
| NativeScript HTTP transport | unverified | adapter | none | none | Needs device network tests |
| Secure cookie/session persistence | provisional | adapter | none | `persistence.test.ts` (injected store) | Device keychain/keystore not tested |
| Lifecycle/connectivity sync | unverified | adapter | none | none | Requires device/application integration |
| Observable bindings | unverified | adapter | none | none | NativeScript runtime not tested |
| Custom transport / certificate pinning | provisional | injected transport | none | fake transport in core tests | Pinning implementation is application-supplied |

## Status vocabulary

- **unverified** — implemented or planned, but no live contract evidence.
- **provisional** — implementation plus unit/synthetic fixture evidence; real server not yet demonstrated.
- **verified** — observed on the stated 4D version/build and platform with a recorded fixture and test.
- **unsupported** — deliberately not implemented.

## Promotion checklist

1. Run the reference server with a recorded 4D version/build and REST settings.
2. Capture the exact request and response (including headers and error bodies) into `fixtures/protocol/`.
3. Add an integration test that runs against that server and asserts the same shape.
4. Replace the `provisional` row with `verified`, naming the fixture and test.
5. For iOS/Android features, record the device/OS/NativeScript versions and run the device test in CI or a documented manual job.

Anything not in this table is not a compatibility claim.
