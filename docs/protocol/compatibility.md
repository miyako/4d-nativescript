# 4D REST compatibility ledger

This is the source of truth for feature status. Live checks were run against one disposable local server (see [the verification report](../verification.md)). Rows marked `verified` mean observed on that build and configuration only; they do not imply other 4D versions, HTTPS deployments or NativeScript devices. `provisional` means implementation plus synthetic/unit evidence without that particular live contract. `unverified` means implemented without contract evidence. `unsupported` means deliberately not provided.

## Evidence environment for `verified` rows

- SDK version: workspace `0.1.0`
- 4D version/build: **4D 21.2, build 21.100711** (REST header `4D/21.0.2`, bundle version `21.0.2`)
- Reference project: [reference_server](../../reference_server/README.md), runnable and executed
- REST settings: standalone HTTP on `127.0.0.1:28080`, Force Login, restricted by default, admin and staff roles
- Tested host: macOS 27.3.1, Node `v26.13.1`; no iOS/Android device
- Live test: [`pnpm probe:live`](../../scripts/probe-real-fourd.mjs)
- Real captures: [verified-4d-21.2/captures.json](../../fixtures/protocol/verified-4d-21.2/captures.json) (cookies and passwords removed)
- Synthetic corpus: [fixtures/protocol](../../fixtures/protocol/README.md)

## Feature ledger

| Feature | Status | Implementation | Fixture | Test | Known limitation |
| --- | --- | --- | --- | --- | --- |
| `$catalog` / `$catalog/$all` discovery | verified | core catalog | real captures | `probe-real-fourd.mjs` | Observed on one build; catalog version field was absent |
| URL encoding and query syntax | verified | URI builder | real captures | `probe-real-fourd.mjs` | Simple filter/order/top case verified; complex placeholders remain unit-tested |
| Session cookie round-trip | verified | cookie store | real captures (headers redacted) | `probe-real-fourd.mjs` | One server cookie; persistent/device storage not tested |
| Cookie path/expiry/origin isolation | provisional | cookie store | `session-expiry.json` | `uri-cookies.test.ts` | Parser rules tested synthetically, not against varied real cookies |
| Guest session | provisional | auth profiles | `catalog-all.json` | `client.test.ts` | Guest REST policy not live-tested |
| Force Login (`authentify`) | verified | auth profiles | real captures | `probe-real-fourd.mjs` | Success shape is this project's shape; refusal/custom predicates not live-tested |
| Directory auth | unverified | auth profiles | none | none | Server directory policy must be verified |
| Custom auth | unverified | auth profiles | none | none | Application-defined |
| Session expiry and one-shot GET re-authentication | unverified | auth state machine | `session-expiry.json` | none against a real 401 expiry | POST/write retry deliberately not automatic |
| Query filters, `$params`, attributes, order, top/skip | verified | DataClass/query builder | real captures | `probe-real-fourd.mjs` | Filtered/ordered query verified; attributes, pagination edge cases, computed options not all live-tested |
| Entity create/update/delete with `__KEY`/`__STAMP` | verified | ORDA entities | real captures | `probe-real-fourd.mjs` | Tested on Employees only |
| Stale-stamp conflict | verified | error mapping | real captures | `probe-real-fourd.mjs` | This server returned HTTP 400, code 1263 (the mapper also recognizes 2016) |
| Entity-set create/page/release | verified | core entity set | real captures | `probe-real-fourd.mjs` | Release is `POST /rest/$entityset/$release` with the identifier in the body; TTL and legacy fallback not live-tested |
| Functions at datastore/DataClass/entity scopes | verified | function invoker | real captures | `probe-real-fourd.mjs` | Tested with this project's exposed functions and arguments |
| Singleton-scope functions | unverified | function invoker | none | none | No singleton data class in the reference project |
| Selection-scope functions | unverified | function invoker | `functions.json` | none | Requires an entity set and a server-exposed selection function |
| Relations and `$expand` | unverified | ORDA entities | none | none | No relation metadata in the verified project |
| Image upload (`$rawPict`) | verified | upload client | real captures (metadata only) | `probe-real-fourd.mjs` | PNG only; upload request bytes are not stored in the capture |
| Binary upload (`$binary`) | unverified | upload client | `upload.json` | none | Different query mode not live-tested |
| Image download / deferred image URI | verified | core serialization/upload | real captures | `probe-real-fourd.mjs` | Native platform file paths unverified |
| Locks / atomic operations | unsupported | — | — | — | No verified 4D REST contract used; callers must not assume these |
| `__GlobalStamp` / `__DeletedRecords` sync contract | unverified | offline scope API accepts caller contract | `global-stamp.json` | none | The verified catalog does not expose a sync contract; SDK never invents fields |
| Offline schema/migrations and restart persistence | provisional | offline database | `seed.json` | `cache.test.ts` | Node SQLite live; device SQLite driver must be supplied |
| Cache policies | provisional | offline cache | `query.json` | `cache.test.ts` | Not exercised against the live server |
| Seed import | provisional | offline database | `seed.json` | `cache.test.ts` | Must use the correct catalog hash |
| Durable ordered outbox and local-key remap | verified | offline outbox | real captures (server create) | `probe-real-fourd.mjs`, `outbox.test.ts` | Live verification covers one create → replay → remap; update/delete/function replay remain unit-tested |
| Unknown write outcomes / in-flight recovery | provisional | offline outbox | none | `outbox.test.ts` | Never auto-replayed; not fault-injected against the live server |
| Conflict inspection and clientWins/serverWins/merge | provisional | offline outbox | `conflict-stale-stamp.json` | `outbox.test.ts` | Manual merge semantics are application-defined |
| Cursor commit + tombstones atomically | provisional | offline sync | `global-stamp.json` | `cache.test.ts` | Caller supplies cursor and reconciliation data |
| Catalog codegen and deterministic output | verified | codegen | real captures + `catalog-all.json` | live CLI run, `generate.test.ts`, CLI compile test | Remote catalog generation works; manifest/function generation remains synthetic |
| Seed export CLI | provisional | codegen CLI | `seed.json` | `generate.test.ts` (library) | Not run against the live server |
| NativeScript HTTP transport | unverified | adapter | none | none | Requires device networking |
| Secure cookie/session persistence | provisional | adapter | none | `persistence.test.ts` (injected store) | Device keychain/keystore not tested |
| Lifecycle/connectivity sync | unverified | adapter | none | none | Requires device/application integration |
| Observable bindings | unverified | adapter | none | none | NativeScript runtime not tested |
| Custom transport / certificate pinning | provisional | injected transport | none | fake transport in core tests | Pinning implementation is application-supplied |

## Status vocabulary

- **unverified** — implemented or planned, but no live contract evidence.
- **provisional** — implementation plus unit/synthetic fixture evidence; real server not yet demonstrated for this feature.
- **verified** — observed on the stated 4D version/build and platform with a recorded capture and live test.
- **unsupported** — deliberately not implemented.

## Promotion checklist

1. Run the reference server and record the 4D version/build, REST settings and host platform.
2. Capture the exact request and response (redacting cookies and credentials) into `fixtures/protocol/`.
3. Add or extend a live test that asserts the observed shape.
4. Update the row, naming the capture and test.
5. For iOS/Android features, record the device/OS/NativeScript versions and run the device test in CI or a documented manual job.

Anything not in this table is not a compatibility claim.
