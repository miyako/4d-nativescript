# Errors and troubleshooting

`FourDError` has a stable `kind`, optional HTTP `status`, `serverCode`, `operation`, `requestId`, `retryable`, `details`, `cause` and redacted `responseBody`. Subclasses include `FourDNetworkError`, `FourDAuthError`, `FourDConflictError`, `FourDNotFoundError`, `FourDValidationError`, `FourDSerializationError` and `FourDOfflineError`.

| Symptom | Likely action |
| --- | --- |
| `validation` on base URL | Use HTTPS. For local dev pass `allowInsecureHttp: true`; never embed credentials in the URL. |
| Login throws `auth` | Check `authentify()` success shape, Force Login policy, and whether the account/session is allowed. Credentials are redacted. |
| `network` with `outcome: "unknown"` on a write | The server may have applied it. Inspect state; for offline rows call `requeueOutbox` after reconciliation. |
| `conflict` with server code `2016` or similar | Reload, then merge and save with the current stamp. Server-specific codes must come from the reference server. |
| `not-found` | Check data-class/key, deleted records, or REST access. |
| A function is refused | Add its name to `functionAllowlist` or remove the allowlist; ensure the target scope is explicit. |
| Cache miss in `cacheOnly` | Prime the cache with `networkFirst`/SWR or `importSeed`, or handle the `offline` error. |
| Secure storage unavailable | Install the optional peer or inject a `SecureStore`; avoid storing credentials. |
| Codegen drift | Regenerate after reviewing the catalog/manifest change. Do not hand-edit generated files. |

Status codes are mapped through an error mapper; 401/402/403/404/409/500 can have server-specific meanings. Use `errorMapper` once the target server's behavior is known. Verify errors and server codes against the reference server before production claims.
