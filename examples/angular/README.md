# Optional Angular sketch

Angular is intentionally **not** a dependency of the SDK packages. A host application can wrap the core client in an injectable service and expose `Observable`s around selections/entities; use `bindable()` from `nativescript-4d` only when NativeScript Observable binding is needed.

```ts
@Injectable({ providedIn: "root" })
export class FourDService {
  private client = createClient({ baseUrl: environment.fourdUrl, transport: new NodeFetchTransport() });
  async customers() {
    return this.client.dataClass<Customer>("Customer").list({ top: 50 });
  }
}
```

This directory is a documentation sketch; it is intentionally outside the pnpm workspace and CI.
