# Disposable 4D reference server

This is a **runnable 4D Server project** for local verification of the SDK. It was built, seeded and served on this computer with **4D 21.2 (build 21.100711; REST header `4D/21.0.2`)** on macOS 27.3.1. It is disposable test material: the credentials are public test values, the data is synthetic, and nothing here is a production authentication or sync implementation.

The live results are recorded in [the verification report](../docs/verification.md) and the [compatibility ledger](../docs/protocol/compatibility.md).

## Contents

- `Project/ReferenceServer.4DProject` — 4D project metadata
- `Project/Sources/catalog.4DCatalog` — four ORDA tables: `Employees`, `Departments`, `Users`, `MobileMutations`, each with an autosequence numeric primary key
- `Project/Sources/Classes/DataStore.4dm` — exposed `authentify`, CLI capability and starter push/pull datastore functions. `authentify` accepts the SDK's `name` credential field and establishes role privileges.
- `Project/Sources/Classes/Employees.4dm` — `mobileSearch` dataclass function
- `Project/Sources/Classes/EmployeesEntity.4dm` — `touch` entity function
- `Project/Sources/methods/boot.4dm` — seeds an empty data file, then starts the standalone web server
- `Project/Sources/methods/seed.4dm` — deterministic employee, department and user seed
- `Project/Sources/DatabaseMethods/onServerStartup.4dm` — 4D Server startup hook calling `boot`
- `Project/Sources/roles.json` — force-login and role-based write restrictions
- `Project/Sources/settings.4DSettings` — standalone HTTP server and REST settings on port `28080`

Runtime-generated `Data/`, `userPreferences.*/`, `Project/DerivedData/` and `WebFolder/` are ignored and can be recreated.

## Launch

From this directory:

```bash
mkdir -p Data
"/Applications/4D 21.2/4D Server.app/Contents/MacOS/4D Server" \
  --project "$PWD/Project/ReferenceServer.4DProject" \
  --data "$PWD/Data/ReferenceServer.4dd" \
  --create-data --headless
```

The REST server is reachable at `http://127.0.0.1:28080/rest`. The process is long-running; use a separate terminal for tests. 4D Server runs `On Server Startup`, so no `--startup-method` flag is needed. Use the matching application path for another 4D installation.

The local data file is recreatable. If you need a clean seed, stop this server process, remove the `reference_server/Data` directory (verify the path first), and launch again with `--create-data`. Never point this project or the probe at production data.

## Probe

From the repository root, while the server is running:

```bash
pnpm probe:live
```

The probe is [scripts/probe-real-fourd.mjs](../scripts/probe-real-fourd.mjs). It creates and removes its own employees and tests:

- Force Login and role identities
- catalog discovery
- filtered/ordered queries
- create, read, update, stale-stamp conflict and delete
- datastore, DataClass and entity functions
- entity-set open, page and `POST /rest/$entityset/$release`
- image upload, attachment and download (PNG signature and dimensions)
- offline outbox replay with live local-key remapping
- staff write denial

It prints a JSON summary and ends with `LIVE_4D_PROBE_OK`. Environment overrides are `FOURD_URL`, `FOURD_ADMIN_USERNAME`, `FOURD_ADMIN_PASSWORD`, `FOURD_STAFF_USERNAME` and `FOURD_STAFF_PASSWORD`.

## Disposable accounts and roles

| Username | Password | Role |
| --- | --- | --- |
| `admin` | `4d-test-admin-2026` | admin: read, write, execute |
| `staff` | `4d-test-staff-2026` | staff: read and execute; writes denied |

The passwords are hashed in the seeded database. Replace the accounts and authentication logic before any shared or network-accessible use.

## Verified observations

The probe produced these results on the recorded build:

- stale-stamp writes return HTTP `400`, server code `1263`, mapped to `conflict`
- deletes/reads after delete return HTTP `404`, code `1542`, mapped to `not-found`
- staff write denial returns HTTP `401`, code `1559`, mapped to `forbidden`
- entity-set release succeeds as exactly `POST /rest/$entityset/$release` with HTTP `200`, without the legacy fallback
- the image upload/download round trip returned a valid 1x1 PNG

Sanitized real exchanges are in [fixtures/protocol/verified-4d-21.2/captures.json](../fixtures/protocol/verified-4d-21.2/captures.json).

## Not verified by this server

- other 4D versions/builds and Windows/Linux servers
- Directory authentication, custom SSO and session-expiry re-authentication
- guest access, relations/`$expand`, singleton and selection functions
- binary (`$binary`) upload and global-stamp/deleted-record sync contracts
- NativeScript device networking, persistence and lifecycle

The starter push/pull functions return an empty change page; they are not a delta-sync implementation.
