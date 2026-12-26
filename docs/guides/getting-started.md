# Getting started

## Prerequisites

- Node `>=22.5` for building, tests and Node tooling (the offline Node driver uses `node:sqlite`); pnpm `9.15.9`; TypeScript `5.7.x`.
- A 4D Server exposing REST and a REST-enabled data store. For Force Login, configure the server's login policy and an `authentify()` method whose accepted result shape matches the auth profile (see the reference server).
- NativeScript `>=8` for the adapter. The workspace peer setup is `@nativescript/core 9.2.2`.
- iOS/Android tooling is required only for device builds; it is not required for this repository's unit suite.

Install dependencies and verify the workspace:

```bash
pnpm install
pnpm typecheck
pnpm test
```

## Core client without NativeScript

`@miyako/4d-core` never creates a transport. Inject one, such as the Node `fetch` transport exported by the codegen package:

```ts
import { createClient } from "@miyako/4d-core";
import { NodeFetchTransport } from "@miyako/4d-codegen";

const client = createClient({
  baseUrl: "https://erp.example.com",
  transport: new NodeFetchTransport(),
  auth: { mode: "forceLogin", functionName: "authentify" },
  functionAllowlist: ["authentify", "rebuildDashboard"],
});

await client.initialize(); // restores persisted session, if any
await client.auth.login({ name: "ada", password: process.env.FOURD_PASSWORD! });
```

Calling `initialize()` does not log in. Login is explicit so credentials never need to be stored by the SDK.

## Catalog

```ts
const catalog = await client.catalog.load();
console.log(catalog.dataClasses.map((item) => item.name));
```

Use the catalog to feed codegen or to discover metadata at runtime. Resolve function calls by name; the SDK does not guess entity-function paths from catalog metadata.

## Query and edit

```ts
const customers = client.dataClass<{ name: string; active: boolean }>("Customer");
const page = await customers.list({ top: 20, orderBy: "name" });
const customer = page.entities[0];
if (customer) {
  customer.name = "Ada Lovelace"; // marks only `name` dirty
  await customer.save();          // sends __KEY and __STAMP
}
```

Typed errors are described in [errors](errors.md). See [queries and entities](queries-and-entities.md) for filters, paging, relations and functions.

## NativeScript app

```ts
import { FourD } from "nativescript-4d";

const client = await FourD.connect({
  baseUrl: "https://erp.example.com",
  auth: { mode: "forceLogin", functionName: "authentify" },
  useSecureStorage: true,
  secureNamespace: "com.example.erp",
  functionAllowlist: ["authentify"],
});
```

`useSecureStorage` requires the optional `@nativescript/secure-storage` peer. Without it, pass an implementation through `secureStore` or accept memory-only session state. Do not put credentials in the secure store.

The repository includes a [vanilla example](../../examples/vanilla/README.md) showing login, list/detail/edit, reconnect and error handling.

## Server specifics

4D response details differ by version and REST settings. The compatibility ledger marks anything not demonstrated against a real server as `provisional`, and every fixture in this repository is synthetic. Use the [reference server](../../reference_server/README.md) to promote entries before relying on a feature in production.
