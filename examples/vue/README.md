# Optional Vue sketch

Vue is intentionally **not** a dependency of the SDK packages. Wrap a core client in a composable and keep the protocol rules in `@miyako/4d-core`.

```ts
export function useCustomers() {
  const client = createClient({ baseUrl: import.meta.env.VITE_FOURD_URL, transport: new NativeScriptTransport() });
  const customers = ref<Customer[]>([]);
  async function load() {
    customers.value = (await client.dataClass<Customer>("Customer").list({ top: 50 })).entities;
  }
  return { customers, load };
}
```

This directory is a documentation sketch; it is intentionally outside the pnpm workspace and CI.
