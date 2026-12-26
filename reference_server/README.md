# Disposable 4D reference server

This directory is a **not-yet-executed skeleton** for a disposable REST server. It exists so protocol assumptions can be promoted from `provisional` to `verified`. It is not evidence that the SDK works against 4D.

## Required server setup

1. Create a 4D project using a supported 4D version and enable REST access for the data store.
2. Create the sample data classes `Customer`, `Order` and singleton `Settings` (or import a structure matching [the catalog fixture](../fixtures/catalog/sample-retail-catalog.json)).
3. Add entity/data-class attributes such as `Customer.name`, `Customer.active`, `Customer.createdAt`, `Customer.lifetime`, `Order.total`, and relation fields. Record the actual metadata in `fixtures/protocol/catalog-all.json`.
4. Enable the server's Force Login policy for `authentify` testing. Put the sample class functions in `Project/Sources/Classes/` and expose them to REST as required by your 4D version.
5. Configure a test account and a disposable database. Never run this server against production data.

The checked-in `DataStore.4dm` and `Customer.4dm` are illustrative skeletons. The `authentify` sample accepts non-empty credentials to make a local smoke run easy; **do not deploy it as an authentication policy**. Replace it with your real authentication and privilege checks.

## Manual test sequence

1. Start 4D Server and confirm `GET /rest/$catalog/$all` returns the sample metadata.
2. Run the core's reference integration test (to be added when a server URL is available) with:

   ```bash
   FOURD_URL=http://127.0.0.1:8044 \
   FOURD_USERNAME=developer \
   FOURD_PASSWORD=... \
   pnpm vitest run packages/4d-core/test/reference.test.ts
   ```

   That file is intentionally absent until real captures exist. Do not copy synthetic fixtures into a `verified` ledger row.
3. Exercise guest access, successful/refused login, session expiry, each query option, CRUD with stale stamps, every function scope, entity sets, relation access, upload/download and any `__GlobalStamp`/`__DeletedRecords` support individually.
4. Capture request method/path/query/body and response status/headers/body into `fixtures/protocol/`. Redact cookies and credentials.
5. Fill the 4D version/build, REST settings, account/privileges, platform and test name in `docs/protocol/compatibility.md`.
6. Only then change the row to `verified`.

## What is deliberately unverified

- Exact `authentify()` verdict shape and session cookie behavior.
- Whether error code `2016` identifies a stale stamp in your server version.
- Entity-set response field names, TTL units and release endpoint behavior.
- Function exposure rules and request argument order.
- Upload multipart shape and binary response metadata.
- Global-stamp/deleted-record support, which requires a server component.

## Fixtures

`reference_server/fixtures/` is where real captures should be stored before promotion. It is empty by design; current protocol fixtures are synthetic.
