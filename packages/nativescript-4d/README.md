# nativescript-4d

NativeScript adapter around `@miyako/4d-core`. It adds the default `Http` transport, optional secure cookie/session storage, connectivity and lifecycle hooks, Observable bindings and file helpers.

```ts
import { FourD } from "nativescript-4d";

const client = await FourD.connect({
  baseUrl: "https://erp.example.com",
  auth: { mode: "forceLogin", functionName: "authentify" },
  useSecureStorage: true,
  secureNamespace: "com.example.erp",
});
const lifecycle = FourD.attach(client, {
  syncOnForeground: true,
  observeConnectivity: true,
  sync: async () => {
    // Call the application's offline sync service here.
  },
});
await lifecycle.start();
```

`@nativescript/core` is a peer dependency. `@nativescript/secure-storage` is optional and loaded only when `useSecureStorage: true`. Device verification is required before production use; see the [compatibility ledger](../../docs/protocol/compatibility.md).

```bash
pnpm --filter nativescript-4d build
```
