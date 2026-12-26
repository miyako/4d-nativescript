# NativeScript 4D REST/ORDA SDK
## Full developer implementation specification

**Document status:** Implementation baseline  
**Target:** NativeScript applications on iOS and Android  
**Primary language:** TypeScript  
**Protocol:** 4D REST / ORDA  
**Repository:** `4d-nativescript` (working name)

---

## 1. Executive summary

Build a TypeScript-first SDK that lets NativeScript developers connect to a 4D Server REST endpoint and use its ORDA capabilities without manually managing HTTP requests, sessions, catalog metadata, entity metadata, pagination, functions, files, or offline synchronization.

The SDK is a reusable protocol client first and a NativeScript integration second:

- `@miyako/4d-core` implements the 4D REST/ORDA protocol without a NativeScript dependency.
- `nativescript-4d` supplies NativeScript transport, secure persistence, lifecycle, connectivity, file and binding integrations.
- `@miyako/4d-offline` adds a durable local database, cache, outbox, synchronization and conflict handling.
- `@miyako/4d-codegen` generates typed models and client facades from a 4D catalog plus an optional developer manifest.
- Framework wrappers (Angular, Vue, React) are optional future integrations, not dependencies of the core.

The first release must deliver a complete online REST/ORDA vertical slice. Offline synchronization and code generation are planned as first-class extensions, but must not delay a correct protocol core.

### 1.1 Product goals

1. Make the 4D REST API approachable through idiomatic TypeScript.
2. Preserve the semantics and metadata of ORDA rather than disguising it as a generic ORM.
3. Support multiple servers, users, sessions and independently scoped contexts in one application.
4. Work on both iOS and Android with the same public API.
5. Keep protocol logic testable in Node without bundling Node-specific APIs into the app.
6. Support the important capabilities of 4D Go Mobile—catalog-driven data access, context-aware actions, authentication, embedded/offline data and synchronization—where they can be implemented over documented REST endpoints or an explicit server contract.
7. Maintain a shared protocol compatibility ledger and fixtures that can also be used by the related Dart/Flutter client.

### 1.2 Non-goals

- Reimplementing the 4D Mobile App project generator.
- Replacing 4D business logic with client-side business rules.
- Bypassing server-side privileges or authorization.
- Claiming true offline parity where the REST protocol does not provide the required change/deletion information.
- Making NativeScript UI frameworks mandatory.
- Providing a generic ORM that erases 4D-specific behavior.

---

## 2. Evidence and architectural decisions

The supplied studies agree on the core separation and most major features. This specification consolidates them and resolves their differences explicitly.

| Source | Strongest contribution adopted |
|---|---|
| GPT study | Clear two-package core/NativeScript split; REST surface inventory; transport abstraction; advanced protocol modules; testing and compatibility ledger |
| Gemini study | Practical NativeScript HTTP integration; session reuse; query builder; DataClass repository; entity metadata and optimistic locking |
| Grok study | Small M1 vertical slice; explicit function call shapes; transport boundary; typed errors; server verification checklist |
| Meta study | Monorepo and optional package decomposition; immutable/forked contexts; authentication profiles; offline cache/outbox; Go Mobile parity analysis; codegen and lifecycle |
| Claude prototype | Concrete TypeScript starting point for client, DataClass paging, typed errors, sync pull, NativeScript transport and a reference 4D server fixture |

### 2.1 Decisions where the studies disagree

**Cookie handling:** Some studies recommend a manually managed cookie jar; the Claude prototype delegates cookie persistence to the native platform. Do not hardwire either assumption. Define a `CookieStore`/session boundary and provide two strategies: explicit SDK-managed cookies (the deterministic default) and native cookie-store integration (optional, only after platform tests). Never run both strategies simultaneously for the same client. Verify actual 4D cookie names and attributes from response headers; do not hardcode `WASID4D` or `4DSID`.

**Offline deletion tracking:** One study proposes `__GlobalStamp` and `__DeletedRecords`; another correctly warns that plain REST queries do not inherently provide deletion tombstones. Treat `__DeletedRecords` as a server-side contract that must be installed and verified, not as a universal REST feature. Without it, deletion detection requires periodic full reconciliation and cannot be described as true incremental sync.

**Authentication:** Support named profiles rather than a single universal login assumption. Force Login with an exposed `ds.authentify()` function is the recommended modern profile in the studies, but the result shape and refusal semantics are server-defined and must be configurable/verified. Legacy directory login, guest, custom SSO and Go Mobile-specific authentication must be separate profiles. The Go Mobile authentication callback is not automatically equivalent to ordinary REST authentication.

**NativeScript transport:** Use `@nativescript/core` HTTP as the default adapter initially. Keep transport injectable so users can supply an HTTPS implementation with connection pooling or certificate pinning. Do not make a community HTTP plugin mandatory without a demonstrated need.

**Package naming:** The studies use both `@4d/*` and `@miyako/*`. Use `@miyako/*` as the working namespace in this specification; confirm npm ownership and naming before publishing. The public import should remain simple.

**Status of code in the archive:** The nested Claude prototype says it was type-checked against NativeScript 9.2.2 and tested with five fake-transport tests, but not against a real 4D Server or device. Treat it as a useful scaffold, not proof of protocol compatibility. Its README explicitly lists uploads, locks, atomic batches, images, date conversion and offline queue as uncovered.

---

## 3. Repository and package architecture

Use a pnpm workspace monorepo.

```text
4d-nativescript/
├── packages/
│   ├── 4d-core/
│   │   ├── src/
│   │   │   ├── client/
│   │   │   ├── transport/
│   │   │   ├── session/
│   │   │   ├── auth/
│   │   │   ├── context/
│   │   │   ├── catalog/
│   │   │   ├── datastore/
│   │   │   ├── dataclass/
│   │   │   ├── query/
│   │   │   ├── entity/
│   │   │   ├── selection/
│   │   │   ├── entity-set/
│   │   │   ├── functions/
│   │   │   ├── actions/
│   │   │   ├── upload/
│   │   │   ├── binary/
│   │   │   ├── serialization/
│   │   │   └── errors/
│   │   └── test/
│   ├── nativescript-4d/
│   │   ├── src/
│   │   │   ├── transport/
│   │   │   ├── secure-storage/
│   │   │   ├── lifecycle/
│   │   │   ├── connectivity/
│   │   │   ├── observable/
│   │   │   ├── files/
│   │   │   └── index.ts
│   │   └── test/
│   ├── 4d-offline/
│   │   ├── src/
│   │   │   ├── database/
│   │   │   ├── cache/
│   │   │   ├── outbox/
│   │   │   ├── sync/
│   │   │   └── conflicts/
│   │   └── test/
│   └── 4d-codegen/
│       ├── src/
│       ├── templates/
│       └── test/
├── examples/
│   ├── vanilla/
│   ├── angular/
│   └── vue/
├── reference_server/
│   ├── project/
│   ├── fixtures/
│   └── README.md
├── docs/
│   ├── architecture/
│   ├── protocol/
│   │   ├── compatibility.md
│   │   └── fixtures/
│   ├── guides/
│   └── api/
├── scripts/
├── pnpm-workspace.yaml
├── package.json
└── README.md
```

### 3.1 Package responsibilities

| Package | Required responsibility | Dependency policy |
|---|---|---|
| `@miyako/4d-core` | URI construction, transport contracts, cookie/session lifecycle, auth, catalog, ORDA, query, entity metadata, functions, serialization and errors | No NativeScript, SQLite or UI dependencies |
| `nativescript-4d` | Public NativeScript facade, default HTTP transport, secure storage adapters, lifecycle/connectivity hooks, Observable bindings, native file helpers | Peer dependency on `@nativescript/core`; secure storage optional |
| `@miyako/4d-offline` | SQLite schema/migrations, local cache, seed import, outbox, sync scopes, conflict workflow | Core dependency; SQLite driver injected or peer dependency |
| `@miyako/4d-codegen` | Node CLI, catalog retrieval, model and DataClass generation, seed export, manifest merge | Node-only; never bundled into mobile app |
| Future framework adapters | Angular services/RxJS, Vue composables, React hooks | Optional peer integrations |

The root `nativescript-4d` package should be the obvious import for NativeScript users and re-export the core API. Advanced packages remain independently installable.

### 3.2 Dependency direction

```text
NativeScript application
        |
        v
nativescript-4d -------> @miyako/4d-core
        |                       |
        |                       v
        |                 FourDTransport
        |                       |
        v                       v
NativeScript APIs          4D REST / ORDA
        |
        +------ optional @miyako/4d-offline
        |
        +------ optional secure storage

@miyako/4d-codegen (Node CLI) ---> $catalog/$all ---> generated TS
```

Core must not import `@nativescript/core`, DOM APIs, Node `http`, Node filesystem APIs or platform globals. Platform-specific functionality is injected through interfaces.

---

## 4. Public developer experience

### 4.1 Basic connection

```ts
import { FourD } from 'nativescript-4d';

const ds = await FourD.connect({
  baseUrl: 'https://erp.example.com',
  auth: { mode: 'forceLogin' },
});

await ds.auth.login({ name: username, password });
const catalog = await ds.catalog.load();

const employees = ds.dataClass<Employee>('Employee');
const page = await employees.query()
  .filter('active = :1', [true])
  .orderBy('lastName asc')
  .attributes('firstName', 'lastName', 'email')
  .top(50)
  .fetch();

console.log(page.entities);
```

`FourD.connect` constructs a client and establishes/initializes its transport and session context. It must not silently authenticate unless configured to do so.

### 4.2 CRUD and entity behavior

```ts
const employee = await employees.get(42);
employee.firstName = 'Alex';
await employee.save();

const created = await employees.create({
  firstName: 'Sam',
  lastName: 'Lee',
});

await created.delete();
```

Entity instances preserve `__KEY`, `__STAMP` and `__TIMESTAMP` as protocol metadata. These fields should not accidentally appear in UI bindings or ordinary JSON serialization. Expose explicit `key`, `stamp`, `toJSON()` and `toWire()` methods.

### 4.3 Functions

```ts
await ds.call('rebuildDashboard', { year: 2026 });
await employees.call('findByExternalId', 'A-123');
await employee.call('approve', { comment: 'Reviewed' });
await selection.call('recalculateTotals');
await ds.singleton('VehicleFactory').call('buildVehicle', { type: 'van' });
```

Provide distinct APIs for datastore, DataClass, entity, entity-selection and singleton function calls. Their REST path and argument serialization must be verified independently. Do not infer a function signature from catalog metadata when the catalog does not expose it.

### 4.4 Raw REST escape hatch

```ts
const response = await ds.rest.get('/$catalog/$all');
```

The raw client must still use the same transport, session, timeout, cookie, error and tracing pipeline. It must not bypass session isolation or security policy.

---

## 5. Core contracts and types

The following are normative design contracts; exact implementation signatures may evolve while preserving behavior.

### 5.1 Configuration

```ts
export interface FourDConfig {
  baseUrl: string;                 // origin or application base; normalize once
  transport: FourDTransport;
  timeoutMs?: number;              // default 30_000
  auth?: AuthConfig;
  cookieStore?: CookieStore;
  sessionPersistence?: SessionPersistence;
  userAgent?: string;
  headers?: Record<string, string>;
  retry?: RetryPolicy;
  logger?: FourDLogger;
  requestId?: () => string;
}
```

Reject malformed URLs, unsupported schemes and credentials embedded in URLs. HTTPS should be the documented production default. Cleartext HTTP must require explicit opt-in for development.

### 5.2 Transport

```ts
export interface FourDTransport {
  send(request: FourDRequest): Promise<FourDResponse>;
  dispose?(): Promise<void>;
}

export interface FourDRequest {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  headers: Record<string, string>;
  body?: string | Uint8Array;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface FourDResponse {
  status: number;
  headers: Record<string, string | string[]>;
  body: string | Uint8Array;
}
```

The transport does not interpret ORDA payloads and does not decide whether a request should be retried. Header lookup must be case-insensitive. The core owns JSON parsing, cookie policy and typed error conversion.

### 5.3 Session and cookie contracts

```ts
export interface CookieStore {
  getCookies(origin: string): Promise<StoredCookie[]>;
  setCookies(origin: string, setCookie: string[]): Promise<void>;
  clear(origin: string): Promise<void>;
}

export interface SessionPersistence {
  load(serverId: string, userPartition: string): Promise<SessionSnapshot | null>;
  save(serverId: string, userPartition: string, value: SessionSnapshot): Promise<void>;
  clear(serverId: string, userPartition: string): Promise<void>;
}
```

Requirements:

- Capture all relevant `Set-Cookie` headers, including multiple header values.
- Preserve cookie name, value, domain, path, expiry/max-age, secure and HTTP-only attributes.
- Send only cookies applicable to the target origin/path.
- Partition sessions by server and user; never share a cookie jar across unrelated client instances by default.
- Do not log cookie values, credentials or authorization headers.
- Allow memory-only operation.
- Secure persistence is an adapter responsibility; `ApplicationSettings` is for non-secret preferences only.
- Logout clears server-side privileges using a configured server function where required, then clears local cookies and secure persistence even if the logout request fails.
- Do not assume native cookie stores are isolated per app/client. Native cookie integration must prove isolation and clear semantics on both platforms.

### 5.4 Error types

Provide stable typed errors:

- `FourDNetworkError`
- `FourDTimeoutError`
- `FourDProtocolError`
- `FourDHttpError`
- `FourDAuthError`
- `FourDSessionUnavailableError`
- `FourDForbiddenError`
- `FourDNotFoundError`
- `FourDValidationError`
- `FourDConflictError`
- `FourDOfflineError`
- `FourDSerializationError`
- `FourDUnsupportedFeatureError`

Every error should carry `status?`, `serverCode?`, `serverMessage?`, `responseBody?`, `requestId?`, and `retryable`. Preserve the original response for diagnostics while redacting secrets.

Do not map status codes blindly. A 401, 402, 403, 404, 409 or 500 may have server-specific meanings; parse the HTTP status and 4D response body, then apply a configurable error mapper. The Claude prototype assumes 401 means expired session and treats one `__STATUS` shape as a conflict; both assumptions require reference-server verification.

---

## 6. URI construction and REST protocol layer

All REST URL construction must be centralized in `UriBuilder`. No module should concatenate `/rest/` paths ad hoc.

Requirements:

- Normalize base URL and trailing slash exactly once.
- Encode path segments separately from query values.
- Preserve existing query parameters when extending a server-returned entity-set URI.
- Correctly encode `$filter`, `$params`, `$orderby`, `$attributes`, `$expand`, `$top`, `$skip`, `$method`, `$timeout` and other supported parameters.
- Never encode the entire query string as one value.
- Preserve server-provided REST paths while replacing an untrusted/foreign host with the configured origin when appropriate.
- Reject non-REST URIs where a REST URI is required.
- Support cancellation and timeouts.
- Include request IDs and safe diagnostic logging.

### 6.1 Protocol feature inventory

Implement the following as independent modules, with a compatibility-ledger entry and real-server contract tests for each.

| Area | Scope |
|---|---|
| Catalog | `$catalog`, `$catalog/$all`, metadata caching and invalidation |
| DataClass | List, get, create, update, delete, query |
| Query | `$filter`, `$params`, `$attributes`, `$orderby`, `$top`, `$limit`, `$skip`, `$expand`, `$compute`, `$distinct` where supported |
| Selection | Count, iteration, first/last, paging, refresh, relation navigation |
| Entity set | Create, page through, reuse, timeout/expiry handling |
| Functions | Datastore, DataClass, entity, entity-selection and singleton |
| Context | Server/user identity, scope and immutable context forks |
| Upload/binary | File upload, BLOB/image retrieval and caching |
| Advanced operations | Locks and atomic/batch operations where supported by the target 4D version |
| Errors | HTTP and 4D body-level errors |
| Serialization | Dates, durations, numbers, UUIDs, blobs, nullability and relation values |

A feature is not complete merely because a query parameter can be emitted. Request shape, response shape, error cases and version compatibility must be tested.

---

## 7. Catalog and metadata

`CatalogClient` must support raw catalog retrieval and a normalized typed representation.

```ts
interface FourDCatalog {
  uniqId?: string;
  dataClasses: DataClassMetadata[];
  raw: unknown;
  fetchedAt: number;
  hash: string;
}

interface DataClassMetadata {
  name: string;
  uri?: string;
  dataURI?: string;
  attributes: AttributeMetadata[];
  methods?: FunctionMetadata[];
  primaryKey?: string;
}
```

Metadata should retain unknown fields from the server to avoid losing forward-compatible information.

Requirements:

1. Fetch `$catalog` and `$catalog/$all` as distinct operations where their response contracts differ.
2. Cache raw and normalized metadata.
3. Compute a deterministic catalog hash.
4. Expose attribute kind/type, read-only/calculated/alias flags, nullability when available, relation target and primary-key information.
5. Invalidate dependent generated metadata and cached query shapes when the hash changes.
6. Do not assume all function signatures are present in catalog output.
7. Provide `catalog.refresh()` and explicit cache policy.
8. Preserve unknown catalog values for future server versions.

---

## 8. Query builder, DataClass and selections

### 8.1 Query builder

Provide a fluent immutable builder:

```ts
const query = employees.query()
  .filter('lastName begin :1 and salary > :2', ['S', 30000])
  .attributes('firstName', 'lastName', 'salary')
  .orderBy('lastName asc')
  .top(50)
  .skip(0)
  .expand('manager');
```

The builder must:

- Treat filter expressions as 4D query language, not SQL.
- Support positional parameters and preserve parameter types.
- Encode filter and parameter syntax exactly as required by the 4D REST API.
- Avoid unsafe string interpolation in examples and documentation.
- Validate numeric paging values and reject negative values.
- Support repeated attributes/expands and stable serialization.
- Offer raw parameter escape hatches for new server features.
- Never claim to validate arbitrary 4D query syntax locally.

The Claude prototype wraps `$filter` and `$orderby` in double quotes and serializes `$params` in a particular quoted form. Treat this as a candidate encoding strategy, not a universal contract, until confirmed against the supported 4D versions.

### 8.2 DataClass API

```ts
interface DataClass<T extends object> {
  query(): QueryBuilder<T>;
  list(query?: QueryOptions): Promise<EntitySelection<T>>;
  get(key: string | number, options?: GetOptions): Promise<Entity<T>>;
  create(values: Partial<T>): Promise<Entity<T>>;
  update(entity: Entity<T>, changes: Partial<T>): Promise<Entity<T>>;
  delete(key: string | number): Promise<void>;
  call<R>(name: string, ...args: unknown[]): Promise<R>;
}
```

`create`, `update` and `delete` must follow the actual REST method and payload conventions. Updates must preserve `__KEY` and `__STAMP` and return refreshed metadata when the server provides it. Never silently update an entity using a stale stamp.

### 8.3 Entity

Entity responsibilities:

- Store key, stamp, timestamp and original metadata separately from user attributes.
- Track dirty attributes.
- Expose `save`, `reload`, `delete`, `call`, `toJSON` and `toWire`.
- Keep calculated and alias attributes read-only when metadata says so.
- Preserve null, missing and undefined semantics.
- Update its stamp after a successful server write.
- Surface optimistic concurrency conflicts with base/local/server representations.
- Avoid mutating the original object on failed writes.

### 8.4 EntitySelection and paging

Distinguish normal collections from server-side entity sets.

Support:

- `count`, `length` when known, `first`, `at`, async iteration.
- `fetchNextPage()` and async generator `pages()`.
- Selection refresh and relation expansion.
- Explicit entity-set creation with configurable TTL.
- Early termination and cleanup where the server supports it.
- Paging metadata such as `__COUNT`, `__SENT`, `__FIRST`, `__ENTITYSET`, `__ENTITYSET_ID` and `__GlobalStamp` where returned.

Entity-set paging is preferred for stable infinite scrolling because a frozen server-side selection can prevent records inserted between requests from shifting page boundaries. Verify the exact endpoint/URI and expiration behavior on real servers.

---

## 9. Authentication, sessions and authorization

### 9.1 Authentication profiles

```ts
type AuthMode =
  | 'guest'
  | 'forceLogin'
  | 'directory'
  | 'mobileEmail'
  | 'custom';
```

- **guest:** establish/use a guest session without a login form where configured.
- **forceLogin:** invoke the exposed datastore `authentify()` function; the server function determines whether credentials are accepted and assigns session privileges.
- **directory:** legacy `$directory/login` profile, isolated from modern force-login logic.
- **mobileEmail:** provisional Go Mobile-compatible flow. Implement only against a verified mobile server contract, including the server authentication callback and guest/login behavior.
- **custom:** developer-supplied headers, token provider or login function for SSO/reverse-proxy deployments.

### 9.2 State machine

```ts
type AuthState =
  | 'anonymous'
  | 'authenticating'
  | 'authenticated'
  | 'pendingVerification'
  | 'expired'
  | 'forbidden';
```

Expose `auth.state`, `auth.onStateChange`, `auth.login`, `auth.logout`, `auth.restore`, `auth.isAuthenticated` and `auth.refresh` where supported.

The result of `authentify()` may be HTTP 200 even when the server function refuses authentication. The SDK must support a configurable `isAuthenticated(result, body)` predicate; do not assume `result === true` for every project.

### 9.3 Reauthentication and request replay

Implement single-flight reauthentication: concurrent expired-session responses share one reauthentication operation.

Replay policy:

- Safe GET requests may be replayed after successful reauthentication, subject to configured limits.
- Non-idempotent POST/function calls must not be replayed automatically unless the caller explicitly supplies an idempotency policy/key or the server contract guarantees safe replay.
- A request whose outcome is unknown after a network failure must be surfaced as indeterminate, not blindly repeated.
- Prevent infinite auth loops.
- Pause dependent requests during refresh and resume/fail them deterministically.

### 9.4 Privileges

Expose server-returned privileges and a convenience `can(action, resource)` helper only when the application provides enough metadata to evaluate it. This is a UI hint, never an authorization boundary. `roles.json` and server-side privilege enforcement remain authoritative.

---

## 10. Context management and actions

A DataStore is not a global singleton. Use one logical store per server and authenticated user.

```ts
interface FourDContext {
  server: {
    baseUrl: string;
    uniqId?: string;
    catalogHash?: string;
  };
  session: {
    userId?: string;
    email?: string;
    privileges: string[];
    state: AuthState;
  };
  scope?: {
    dataClass?: string;
    entityKey?: string | number;
    relationName?: string;
    parent?: { dataClass: string; entityKey: string | number };
  };
  device?: {
    platform?: 'ios' | 'android';
    appVersion?: string;
    locale?: string;
  };
  requestId: string;
}
```

Rules:

1. Context values are immutable snapshots.
2. `ds.fork({ scope })` returns a new scoped facade sharing only safe underlying services/session.
3. A detail view can fork a list context and add entity/parent scope; disposing the detail scope does not mutate the parent.
4. Switching user creates a new logical DataStore and cache partition; never mutate a live identity in place.
5. Catalog identity/hash is part of the context.
6. Device metadata is optional and must not be treated as trusted identity.

### 10.1 Action registry

Support preset and custom actions with explicit scope and parameter contracts.

```ts
interface FourDActionDefinition {
  name: string;
  scope: 'datastore' | 'dataClass' | 'entity' | 'selection';
  parameters?: JsonSchemaLike;
  queueable?: boolean;
  idempotent?: boolean;
  handler?: string;
}
```

Model common Go Mobile-style actions (Add, Edit, Delete, Share, Sort, Open URL) as client-side action definitions or server calls only when the corresponding server behavior exists. Do not assume that a Go Mobile action name maps directly to a standard REST endpoint.

An action invocation carries the forked context (DataClass, entity key and parent relation) and validated parameters. Server-side authorization remains mandatory.

---

## 11. NativeScript integration

### 11.1 Default transport

Implement `NativeScriptTransport` using `@nativescript/core` HTTP APIs. It must:

- Support request method, URL, headers, body, timeout and cancellation where the runtime permits.
- Normalize response headers and body.
- Surface TLS and networking errors as typed transport errors.
- Work on iOS and Android.
- Avoid WebView-based networking.
- Document cleartext HTTP restrictions and recommend HTTPS.

Do not make connection pooling or certificate pinning dependent on a specific plugin. Provide a documented custom transport recipe and an optional hardened HTTPS adapter after platform validation.

### 11.2 Secure storage

Define a `SecureStore` interface. Supply an adapter for a maintained NativeScript secure-storage implementation after verifying its current compatibility with the supported NativeScript version.

- iOS: Keychain-backed storage.
- Android: Keystore-backed encryption/storage.
- Do not store passwords unless explicitly required by an application design.
- Store refresh/session material only when necessary and securely.
- Support memory-only mode.
- Clear by server/user partition.

### 11.3 Lifecycle and connectivity

Expose an opt-in lifecycle service:

```ts
const runtime = FourDNativeScript.attach(ds, {
  restoreSession: true,
  syncOnForeground: true,
  observeConnectivity: true,
});

runtime.start();
runtime.dispose();
```

Responsibilities:

- Detect foreground/background transitions.
- Detect connectivity changes.
- Trigger configured session restoration and offline sync.
- Debounce repeated events.
- Avoid simultaneous syncs.
- Respect OS background execution limits; do not promise continuous background work.
- Allow applications to disable automatic behavior and control it themselves.

### 11.4 Reactive bindings

Core entities remain framework-neutral. NativeScript integration may provide:

- `bindable(entity)` -> NativeScript `Observable`.
- `bindableSelection(selection)` -> `ObservableArray`.
- Property changes that mark entity attributes dirty.
- Loading/error/offline/pending state helpers.
- Disposal/subscription cleanup.

RxJS integration is optional. Angular/Vue/React wrappers should be separate packages or examples and must not leak into core.

### 11.5 Files, images and blobs

Provide platform helpers for local file selection, camera/photo library integration and mapping remote blob/image values to cached files or NativeScript `ImageSource`.

Core represents binary data through a deferred descriptor/stream abstraction, not a NativeScript image class.

Requirements include:

- Download and upload progress.
- Cancellation.
- Content type and size metadata.
- Cache invalidation.
- Safe temporary file cleanup.
- Large-file streaming where the transport supports it.
- Explicit upload endpoint and payload verification.

---

## 12. Offline architecture

Offline is a separate package and must state its guarantees precisely.

### 12.1 Local database

Use SQLite behind an injected driver interface. A suggested initial schema:

```sql
CREATE TABLE _4d_catalog (
  server_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  hash TEXT NOT NULL,
  json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (server_id, user_id)
);

CREATE TABLE _4d_entity (
  server_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  dataclass TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  stamp INTEGER,
  timestamp TEXT,
  json TEXT NOT NULL,
  dirty INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (server_id, user_id, dataclass, entity_key)
);

CREATE TABLE _4d_selection (
  server_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  query_hash TEXT NOT NULL,
  keys_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (server_id, user_id, query_hash)
);

CREATE TABLE _4d_outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  dataclass TEXT NOT NULL,
  entity_key TEXT,
  payload_json TEXT NOT NULL,
  base_stamp INTEGER,
  idempotency_key TEXT,
  state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE _4d_sync_state (
  server_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  cursor TEXT,
  last_sync_at INTEGER,
  PRIMARY KEY (server_id, user_id, scope_id)
);

CREATE TABLE _4d_blob (
  server_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  dataclass TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  attribute TEXT NOT NULL,
  file_path TEXT NOT NULL,
  etag TEXT,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (server_id, user_id, dataclass, entity_key, attribute)
);
```

All database operations must be transactional where a cache update and cursor update must succeed together. Add versioned migrations and indexes based on measured query patterns.

### 12.2 Cache policies

Support per-query policies:

- `networkFirst`
- `cacheFirst`
- `cacheOnly`
- `staleWhileRevalidate`

Suggested defaults: stale-while-revalidate for list screens; network-first for detail screens; cache-only when offline. Defaults must be configurable and clearly documented.

### 12.3 Outbox semantics

A queued mutation records:

- server and user partition;
- operation type and target;
- payload;
- base `__STAMP` where applicable;
- idempotency key where the server supports it;
- ordering sequence;
- retry count and last error;
- state (`pending`, `inFlight`, `conflict`, `failed`, `completed`).

Rules:

1. Persist the operation before reporting it as queued.
2. Apply optimistic local changes in the same local transaction as outbox insertion.
3. Replay in deterministic order, respecting per-entity dependencies.
4. Never queue arbitrary server functions by default.
5. Queue a function only when explicitly declared queueable and idempotent or protected by a server idempotency contract.
6. Do not automatically retry an operation with an unknown outcome.
7. Keep failed and conflict operations inspectable and recoverable.
8. Ensure logout/account switch cannot replay one user's operations under another user's session.

### 12.4 Conflict handling

Use the base entity stamp captured when the local edit began.

On conflict, expose:

```ts
interface FourDConflict<T> {
  entityKey: string;
  base: T;
  local: T;
  server: T;
  baseStamp?: number;
  serverStamp?: number;
  conflictingAttributes: string[];
}
```

Offer resolution strategies: `serverWins`, `clientWins`, `merge` (developer callback) and `manual`. `clientWins` must still submit the latest server stamp or use a server-supported override mechanism; it must not bypass concurrency controls.

### 12.5 Synchronization levels

**Level 1 — REST-only best effort**

- Pull configured scopes.
- Use a queryable timestamp/global stamp where the server exposes one and the behavior is verified.
- Periodically perform full scope reconciliation to detect deletions.
- Clearly document that deletions may remain unknown between reconciliations.
- Persist the sync cursor only after all upserts and deletions in the batch are committed locally.

**Level 2 — explicit server sync contract**

Provide a sample 4D server function (for example `syncChanges(scopeId, cursor)`) returning changed entities, deleted keys and a next cursor. The exact implementation belongs to the server project and must be versioned/documented.

The Claude prototype proposes `__GlobalStamp` and `__DeletedRecords`, modeled on the official mobile SDK. Adopt this only when the reference server demonstrates that these fields/classes exist and their semantics are correct. A record that stops matching a filtered scope is not necessarily a deletion; scope membership changes need explicit handling.

### 12.6 Seed data

The codegen tool may export a catalog and declared seed scopes. The offline package imports the seed snapshot transactionally on first launch and records its catalog hash/version. Seed data is not a substitute for authorization or ongoing sync.

---

## 13. TypeScript code generation

`@miyako/4d-codegen` is a Node CLI and must not be imported by the mobile runtime.

### 13.1 Inputs

- 4D base URL and authentication profile or supplied catalog JSON.
- `$catalog/$all` response.
- Output directory.
- Optional manifest describing function signatures, custom scalar mappings, action definitions and sync scopes.
- Optional seed export configuration.

### 13.2 Outputs

- DataClass interfaces.
- Attribute and relation metadata.
- Typed DataClass accessors.
- Function signature declarations from the developer manifest.
- Catalog hash/version metadata.
- Optional seed snapshot and sync-scope declarations.
- A report of unknown/unmapped catalog types.

### 13.3 Type mapping policy

| 4D catalog type/kind | TypeScript mapping |
|---|---|
| `string`, UUID | `string` |
| `bool` | `boolean` |
| byte/word/long/number | `number` |
| `long64` | configurable `number` with precision warning or `string` |
| date | `Date` at API boundary with raw wire representation preserved |
| duration | `FourDDuration` |
| blob/image | `DeferredBlob` |
| related entity | typed lazy entity reference |
| related entities | typed lazy selection |
| calculated/alias | read-only property when catalog marks it so |
| unknown | `unknown` plus generator warning |

Do not silently coerce `long64` to JavaScript number without warning. Do not assume catalog metadata completely describes function arguments/return types.

### 13.4 Manifest merge

Hand-written declarations must be preserved. Generation should write only generated files or clearly delimited generated regions. Fail or warn on manifest/catalog drift. Never overwrite developer-authored function signatures without explicit force.

### 13.5 CLI baseline

```bash
npx 4d-codegen \
  --url https://erp.example.com \
  --out src/generated/4d \
  --auth forceLogin \
  --manifest 4d.codegen.json \
  --seed
```

Exact flags, environment-variable names, exit codes and credential sourcing must be specified in the CLI implementation plan. Passwords must never be accepted as a visible command-line argument; prefer environment variables, interactive prompts or secure CI secrets.

---

## 14. Security requirements

- HTTPS by default; explicit opt-in for insecure development endpoints.
- Secure cookie/credential storage.
- No secrets in logs, crash reports or generated source.
- Server-side authorization is authoritative.
- Validate server-returned URIs before following them.
- Apply request size and response size limits where practical.
- Support TLS validation; certificate pinning only through an explicit transport implementation and documented rotation strategy.
- Avoid automatic retries for non-idempotent operations.
- Partition cache, session and outbox by server and user.
- Clear or quarantine local user data on logout according to configurable retention policy.
- Do not persist sensitive blobs unless explicitly configured.
- Treat catalog names, function names and server error strings as untrusted data.

---

## 15. Testing and compatibility strategy

A mock transport is necessary but insufficient. Maintain a disposable 4D reference project and run integration tests against real 4D Server versions.

### 15.1 Test layers

1. **Unit tests:** URI encoding, query serialization, cookie parsing, state machine, error mapping, entity dirty tracking, cache policies and outbox transitions.
2. **Contract tests:** exact request/response fixtures recorded from 4D Server.
3. **Reference-server integration tests:** actual catalog, authentication, queries, CRUD, relations, functions, entity sets, upload and sync behavior.
4. **Native platform tests:** iOS and Android cookie continuity, secure storage, TLS, lifecycle, connectivity and file handling.
5. **End-to-end demo:** login, list, detail, edit, offline transition, reconnect and conflict resolution.

### 15.2 Required reference-server coverage

Create fixtures and tests for:

- `$catalog` and `$catalog/$all`.
- Guest and force-login sessions.
- Successful and refused `authentify()` result shapes.
- Expired session behavior and cookie replacement.
- Multiple simultaneous requests and one reauthentication.
- Query filters and `$params` escaping.
- `$attributes`, `$orderby`, `$top`, `$skip`, `$expand`.
- Entity-set creation, paging, TTL and expiration.
- Entity create/update/delete with `__KEY` and `__STAMP`.
- Stale-stamp conflict response.
- Datastore, DataClass, entity, selection and singleton function calls.
- Relation and blob/image behavior.
- Upload and binary response handling.
- `__GlobalStamp` and `__DeletedRecords` only if the server component supplies them.
- Account switching and cache isolation.

### 15.3 Compatibility ledger

`docs/protocol/compatibility.md` is the source of truth. Every feature must be marked:

- `unverified`
- `provisional`
- `verified`
- `unsupported`

Each entry records: 4D version/build, REST setting, server fixture, request, response, tested platforms, test name and known limitations.

The same fixture corpus and ledger vocabulary should be shared conceptually with the Dart/Flutter SDK. Do not force identical implementation code across languages; share protocol truth and regression evidence.

### 15.4 Prototype disposition

The supplied Claude prototype can be imported as a starting point for `FourDClient`, `DataClass`, `Transport`, error classes, paging and the sample `DataStore.4dm`. Before reuse:

- Replace assumptions with verified protocol behavior.
- Review URL/query encoding.
- Review response header handling and cookie strategy.
- Add tests for multiple `Set-Cookie` headers and isolation.
- Confirm the `__STATUS` conflict mapping.
- Confirm whether `__GlobalStamp`/`__DeletedRecords` are supplied by the sample server.
- Add missing upload, lock, atomic, image, date conversion and offline tests.
- Do not treat its five fake-transport tests as real-server certification.

---

## 16. Documentation and examples

Required documentation:

- Installation and supported NativeScript/Node/TypeScript versions.
- Quick start and server prerequisites.
- Force Login configuration and `authentify()` example.
- Guest, directory and custom authentication profiles.
- Catalog and generated types.
- DataClass query and paging.
- Entity CRUD and optimistic concurrency.
- Function calls at every supported scope.
- Context fork and action registry.
- Secure storage and session lifecycle.
- Offline cache policies and limitations.
- Outbox and conflict resolution.
- File/blob upload and download.
- Custom transport and certificate pinning.
- Troubleshooting by typed error.
- 4D version compatibility matrix.
- Reference-server setup and test instructions.

Examples should include vanilla NativeScript first. Angular and Vue examples demonstrate integration but do not define the core API.

---

## 17. Delivery milestones and acceptance criteria

### M0 — Repository and protocol baseline

Deliver workspace, build/test/lint setup, package boundaries, reference server skeleton, compatibility ledger and architecture decision records.

**Acceptance:** all packages build; core imports without NativeScript or Node runtime dependencies; CI runs unit tests.

### M1 — Core REST vertical slice

Deliver URI builder, transport interface, cookie/session abstraction, raw REST, catalog, DataClass query and paging.

**Acceptance:** fixture-backed tests cover URL encoding, cookies, catalog, query and paging; reference-server smoke test succeeds.

### M2 — ORDA and authentication

Deliver auth profiles, state machine, reauthentication policy, typed errors, context forks, entity metadata/dirty tracking, CRUD, relation access and all function call scopes.

**Acceptance:** real-server tests verify login/refusal/expiry, entity stamp updates, stale-stamp conflict and function request shapes.

### M3 — NativeScript integration

Deliver NativeScript transport, secure storage adapter, lifecycle/connectivity integration, observable bindings, file helpers and vanilla demo.

**Acceptance:** iOS and Android tests prove session continuity, secure persistence, account isolation and request behavior.

### M4 — Advanced REST capabilities

Deliver entity-set lifecycle, uploads, binary/image handling, locks and atomic operations according to verified server support.

**Acceptance:** each capability has request/response fixtures, integration tests and a compatibility entry. Unsupported features are reported honestly.

### M5 — Offline package

Deliver SQLite driver contract, migrations, cache, seed import, outbox, sync scopes, retry policy and conflict workflow.

**Acceptance:** offline CRUD survives process restart; outbox replay is ordered; account partitions do not cross; conflicts are surfaced; cursor commits are atomic.

### M6 — Code generation and ecosystem

Deliver catalog codegen, manifest merge, generated typed DataStore, seed export, sample sync function and optional Angular/Vue wrappers.

**Acceptance:** generated code compiles; regeneration is deterministic; developer-authored manifest survives; catalog drift is reported.

---

## 18. Definition of done

The SDK is ready for a stable 1.0 release only when:

- Both iOS and Android are supported by the documented NativeScript version matrix.
- Core has no NativeScript dependency.
- Session cookies are correctly isolated and persisted according to configuration.
- Force Login and at least one alternative auth profile are tested against real servers.
- Catalog, DataClass queries, entity CRUD, optimistic locking, entity sets and all supported function scopes are verified.
- Typed errors preserve useful server diagnostics without leaking secrets.
- Context forks and user partitions behave deterministically.
- Offline guarantees and deletion limitations are documented.
- Codegen output is deterministic and safe to regenerate.
- Every claimed protocol feature has a compatibility-ledger entry.
- A complete sample app demonstrates login, list, detail, edit, reconnect and error handling.
- API documentation and migration policy are published.

---

## 19. Final implementation guidance

Build the protocol core before building convenience wrappers. Preserve the real 4D REST semantics, including server metadata and version-specific behavior. Treat NativeScript as an adapter layer, not the place where protocol rules live.

The most valuable long-term asset is not merely the TypeScript SDK: it is the shared 4D protocol contract, compatibility ledger, reference server and fixture corpus. Those assets allow the NativeScript and Flutter clients to evolve independently while remaining behaviorally consistent.

The first implementation should prioritize correctness in session lifecycle, catalog discovery, query serialization, entity stamps and function calls. Offline synchronization, code generation and Go Mobile-compatible actions should then build on that verified foundation rather than on assumptions.
