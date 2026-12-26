# 4D NativeScript SDK

A pnpm monorepo implementing the design in [DESIGN.md](DESIGN.md): a protocol-first TypeScript client for 4D REST/ORDA, a NativeScript adapter, an injected-SQLite offline package and a Node-only catalog code generator.

> **Verification status.** The unit suite runs against fake transports and SQLite. The reference project has also been run against **4D 21.2 (build 21.100711; REST header `4D/21.0.2`)** on macOS 27.3.1, with a live probe covering authentication, queries, CRUD, functions, entity sets, image transfer and offline outbox replay. NativeScript devices remain untested. See the [verification report](docs/verification.md), the [compatibility ledger](docs/protocol/compatibility.md) and the [reference server](reference_server/README.md).

## Packages

| Package | Responsibility |
| --- | --- |
| [`@miyako/4d-core`](packages/4d-core/README.md) | URI encoding, transport contract, cookies/session, auth, catalog, ORDA entities, functions, uploads, errors. No NativeScript, SQLite or UI dependencies. |
| [`nativescript-4d`](packages/nativescript-4d/README.md) | NativeScript facade, HTTP transport, optional secure storage, lifecycle/connectivity, Observable bindings and file helpers. |
| [`@miyako/4d-offline`](packages/4d-offline/README.md) | SQLite schema/migrations, cache policies, seed import, durable outbox, sync scopes and conflict resolution. SQLite is injected; the Node driver is a subpath only. |
| [`@miyako/4d-codegen`](packages/4d-codegen/README.md) | Node CLI and library for catalog models, typed DataStore, function metadata, seed export and drift checks. Never bundled into the mobile app. |

Requires Node `>=22.5` for build/test (the offline Node driver uses `node:sqlite`), pnpm `9.15.9`, and TypeScript `5.7.x`. The native adapter targets NativeScript `>=8`; the checked-in peer setup uses `9.2.2`.

## Workspace commands

```bash
pnpm install
pnpm typecheck
pnpm lint
pnpm build
pnpm test          # build, then all Vitest suites
pnpm test:unit     # Vitest only; codegen CLI test is skipped until a build exists
pnpm codegen:demo  # generates build/generated-demo from the synthetic catalog fixture
pnpm probe:live    # runs the live probe; requires reference_server on port 28080
```

CI runs `pnpm typecheck`, `pnpm lint` and `pnpm test` from [.github/workflows/ci.yml](.github/workflows/ci.yml).

## Smallest core example

Core code never creates a platform transport. Inject one and use a guest/force-login profile:

```ts
import { createClient } from "@miyako/4d-core";
import { NodeFetchTransport } from "@miyako/4d-codegen";

const client = createClient({
  baseUrl: "https://erp.example.com",
  transport: new NodeFetchTransport(),
  auth: { mode: "forceLogin", functionName: "authentify" },
  functionAllowlist: ["authentify"],
});

await client.initialize();
await client.auth.login({ name: "ada", password: process.env.FOURD_PASSWORD! });
const customers = client.dataClass<{ name: string }>("Customer");
const page = await customers.list({ top: 20 });
const first = page.entities[0];
if (first) {
  first.name = "Ada Lovelace";
  await first.save();
}
```

`NodeFetchTransport` is exported for Node tooling. NativeScript apps use `FourD.connect()` instead.

## NativeScript quick start

```ts
import { FourD } from "nativescript-4d";

const client = await FourD.connect({
  baseUrl: "https://erp.example.com",
  auth: { mode: "forceLogin", functionName: "authentify" },
  useSecureStorage: true,
  secureNamespace: "com.example.erp",
  functionAllowlist: ["authentify", "rebuildDashboard"],
});
await client.auth.login({ name: "ada", password });
const customers = client.dataClass<{ name: string }>("Customer");
const page = await customers.list({ top: 20 });
```

Cookies and session metadata are separate from credentials. Passwords are never persisted by the SDK. The secure-storage peer is optional; if it is not installed use an explicit `secureStore` or memory-only mode.

## Documentation

- [Getting started](docs/guides/getting-started.md)
- [Configuration and auth profiles](docs/guides/configuration.md)
- [Queries and entities](docs/guides/queries-and-entities.md)
- [Offline cache, outbox and sync](docs/guides/offline.md)
- [Code generation](docs/guides/codegen.md)
- [Errors and troubleshooting](docs/guides/errors.md)
- [Architecture decisions](docs/architecture/README.md)
- [Protocol compatibility ledger](docs/protocol/compatibility.md)
- [Live verification report](docs/verification.md)

## Repository layout

- `packages/` — the four publishable packages
- `fixtures/catalog/` — catalog used by codegen tests and the demo
- `fixtures/protocol/` — synthetic request/response corpus plus verified live captures from 4D Server 21.0.2
- `reference_server/` — runnable disposable 4D project, seed and launch notes
- `scripts/probe-real-fourd.mjs` — live integration probe and cleanup
- `examples/` — vanilla NativeScript example plus optional Angular/Vue sketches
- `docs/` — user guides, architecture decisions and compatibility records

## License

MIT
