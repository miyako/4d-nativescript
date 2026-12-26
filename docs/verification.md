# Live 4D verification

Date: 2026-12-27 (Asia/Tokyo). Host: macOS 27.3.1. Node: v26.13.1. Repository commit under test: `dcf18fc` plus the live-probe changes described below.

## Server under test

- Installed application: **4D 21.2**, build **21.100711**; bundle `CFBundleVersion` 21.0.2; REST Server header `4D/21.0.2`
- Project: [reference_server/Project/ReferenceServer.4DProject](../reference_server/Project/ReferenceServer.4DProject)
- Data: generated with `--create-data`, synthetic seed
- Transport: plain HTTP on localhost, port `28080`
- REST mode: Force Login, restricted by default; admin and staff roles
- Start command:

  ```bash
  cd reference_server
  "/Applications/4D 21.2/4D Server.app/Contents/MacOS/4D Server" \
    --project "$PWD/Project/ReferenceServer.4DProject" \
    --data "$PWD/Data/ReferenceServer.4dd" \
    --create-data --headless
  ```

## Command and result

```bash
pnpm probe:live
```

Result: **`LIVE_4D_PROBE_OK`**. The probe creates and removes its own test employees.

Observed results:

| Check | Result |
| --- | --- |
| Catalog discovery | `Employees`, `Departments`, `Users`, `MobileMutations` |
| Force Login | authenticated as user `1`, privilege role `admin` |
| Query | active employees filtered, ordered by name, top 2 returned Ada Lovelace and Grace Hopper |
| Create/read/update | entity created and read back, dirty save advanced the stamp |
| Stale-stamp conflict | HTTP `400`, server code `1263`, SDK kind `conflict` |
| Delete and read-after-delete | HTTP `404`, server code `1542`, SDK kind `not-found` |
| Datastore function | `mobileCapabilities` returned API version `1.0.0` |
| DataClass function | `mobileSearch` returned the expected count and names |
| Entity function | `touch` returned the employee object |
| Entity set | open/page succeeded; release used exactly `POST /rest/$entityset/$release`, HTTP `200`; no legacy release request was sent |
| Image upload | `$rawPict` upload returned an upload ID; assigning it produced a deferred image descriptor |
| Download | returned bytes began with the PNG signature; dimensions were 1x1 |
| Offline outbox | one create replayed against the live server; local key remapped to a server key; read-back matched |
| Staff authorization | staff login succeeded; write denied as HTTP `401`, code `1559`, SDK kind `forbidden` |

The raw probe output is reproducible with the command above. Sanitized real request/response captures are in [fixtures/protocol/verified-4d-21.2/captures.json](../fixtures/protocol/verified-4d-21.2/captures.json); cookies and passwords are removed.

## Code generation against the server

The built CLI was also run with the live catalog:

```bash
FOURD_USERNAME=admin FOURD_PASSWORD=... \
node packages/4d-codegen/dist/cli.js \
  --url http://127.0.0.1:28080 --auth forceLogin --insecure \
  --out /tmp/fourd-live-codegen --force
```

It generated five files for the four live DataClasses. This verifies the remote catalog path; it does not promote the synthetic manifest/function-generation fixtures to server-verified status.

## Limitations

- One build and one local HTTP/Force Login configuration. Other 4D versions, HTTPS, reverse proxies and deployment settings are not implied.
- No iOS or Android device ran. NativeScript transport, secure storage, lifecycle and Observable bindings remain without device evidence.
- Offline verification covers one create → replay → local-key remap path. Cache policies, conflict resolution, unknown write outcomes and sync scopes remain synthetic/unit-tested unless the ledger says otherwise.
- The server's starter push/pull functions acknowledge an empty delta. They are not a real incremental sync contract.
- The captured catalog does not expose `__GlobalStamp`/`__DeletedRecords` as a sync contract.
