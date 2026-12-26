# Code generation

`@miyako/4d-codegen` is Node-only. It consumes a normalized catalog plus a developer manifest and writes deterministic TypeScript.

```bash
# from a live server; credentials come from env vars
FOURD_USERNAME=ada FOURD_PASSWORD=... \
pnpm exec 4d-codegen --url https://erp.example.com --auth forceLogin --out src/generated

# from a catalog fixture
pnpm exec 4d-codegen --catalog fixtures/catalog/sample-retail-catalog.json --out build/generated-demo

# verify without writing; non-zero exit means drift
pnpm exec 4d-codegen --catalog fixtures/catalog/sample-retail-catalog.json --out build/generated-demo --check
```

## Outputs

| File | Contents |
| --- | --- |
| `models.ts` | Entity interfaces and scalar/relation mappings. |
| `catalog.ts` | Catalog metadata, hash and version. |
| `datastore.ts` | `GeneratedDataStore` with typed `DataClass` accessors. |
| `functions.ts` | Function names/signatures from the manifest and typed wrappers. |
| `sync.ts` | Manifest seed and sync-scope metadata. |

If `--manifest` is omitted, an empty manifest is used. Developer-authored manifest data is kept separate from generated files. Regenerate by running the command again; existing files must either match or start with the generated banner. `--force` overrides that guard.

## Manifest

```json
{
  "version": 1,
  "long64": "string",
  "scalars": { "vendor-specific-type": "unknown" },
  "functions": [
    {
      "name": "recalcCustomer",
      "target": "Customer",
      "scope": "entity",
      "parameters": [{ "name": "limit", "type": "number", "optional": true }],
      "returns": "number"
    }
  ],
  "actions": [{ "name": "recalculate", "scope": { "dataClass": "Customer" }, "queueable": true }],
  "seeds": [{ "name": "customers", "dataClass": "Customer" }],
  "syncScopes": [{ "id": "customers", "dataClass": "Customer" }]
}
```

For an `entity` function the generated wrapper always supplies the entity key as the first argument; manifest parameters describe the remaining arguments. `dataclass` and `singleton` functions use `target` plus the manifest parameters. `root` functions use only the name and parameters.

`long64` defaults to `string` with a precision-safe mapping. `long64: "number"` is opt-in and reports a precision warning. Unknown catalog types map to `unknown` and appear in the report unless a `scalars` mapping is supplied.

## Seed export

`--seed` requires `--url`, loads the catalog from the server, and writes `seed.json` with the manifest's seed scopes. Never use the CLI's secret flags; provide `FOURD_USERNAME`/`FOURD_PASSWORD` or the configured environment variables.

The generated output is checked by a Vitest compile test. Drift checks and the generated-file guard are also covered by tests. Live remote catalog input still needs reference-server verification.
