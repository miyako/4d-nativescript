# Configuration and authentication

`FourDConfig` fields used most often:

| Field | Meaning |
| --- | --- |
| `baseUrl` | Origin plus optional application path, e.g. `https://host/app`. HTTPS is required unless `allowInsecureHttp: true`. |
| `transport` | Required `FourDTransport` implementation. |
| `restPath` | REST root below the base, default `/rest`. |
| `auth` | `guest`, `forceLogin`, `directory` or `custom` profile. |
| `cookieStore` | In-memory by default. NativeScript can persist cookies with `PersistentCookieStore`. |
| `sessionPersistence` | Stores session metadata, never passwords. |
| `functionAllowlist` | Optional application allowlist for function calls. Empty/omitted means no allowlist. |
| `retry` | Retry policy for retryable network/server failures. Writes with unknown outcomes are not silently retried. |
| `timeoutMs` | Per-request timeout, default 30 seconds. |
| `headers`, `userAgent`, `requestId`, `logger` | Diagnostics and custom request headers. |
| `errorMapper` | Replace the default status/body-to-typed-error mapping. |
| `getCredentials` | Optional provider used once for safe GET re-authentication. |

## Auth profiles

### Guest

```ts
auth: { mode: "guest" }
```

No login request is sent. The client is usable if the server allows guest REST access and/or directory functions.

### Force Login

```ts
auth: { mode: "forceLogin", functionName: "authentify" }
await client.auth.login({ name: "ada", password: password });
```

Sends `POST /rest/$catalog/authentify` with a positional credentials array. A result is treated as success for booleans, response `result` objects, or a successful `__STATUS` shape; pass `isAuthenticated` to override server-specific verdict parsing. A refusal clears local session state and throws `FourDAuthError`.

### Directory authentication

```ts
auth: { mode: "directory" }
await client.auth.login({ name: "ada", password: password, sessionLength: 3600 });
```

Sets `username-4D` / `password-4D`, plus `session-4D-length` when supplied. The server's directory-login policy must permit REST authentication.

### Custom

```ts
auth: {
  mode: "custom",
  authenticate: async (credentials, context, request) => true,
  tokenProvider: async () => token,
  headerName: "authorization",
}
```

`authenticate` performs the application-specific exchange through the supplied raw request callback and returns whether the session is authenticated. `tokenProvider` adds a header to each request. Credentials are forwarded only through the documented request path and are redacted from errors.

## Sessions and cookies

Cookies are scoped by origin and stored in the injected `CookieStore`. The default `MemoryCookieStore` never shares jars between instances. NativeScript cookies are persisted through `PersistentCookieStore` over `SecureStore`.

Session metadata is partitioned by server and an explicit user partition in `SecureSessionPersistence`. A login, expiry, 401/403 response or account switch clears in-memory identity before switching partition. Re-authentication is single-flight and only retries idempotent GETs; write calls require an explicit retry by the application.

## Precedence and safety

1. HTTPS is mandatory by default; opt into HTTP only for local development.
2. Credentials are supplied at call time or by `getCredentials`; they are not stored in config snapshots.
3. A custom transport can add certificate pinning. The SDK does not implement pinning itself.
4. Visible CLI password flags are rejected; use environment variables.
