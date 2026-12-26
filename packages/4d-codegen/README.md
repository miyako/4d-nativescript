# @miyako/4d-codegen

Node-only catalog code generator. It requires an already-normalized `FourDCatalog` (the CLI can load one from a URL or a catalog JSON fixture), merges a developer-authored manifest, and writes deterministic files with a generated-file banner.

```bash
# credentials only through env vars
FOURD_USERNAME=ada FOURD_PASSWORD=... pnpm exec 4d-codegen \
  --url https://erp.example.com --auth forceLogin --out src/generated

# offline, from a catalog fixture
pnpm exec 4d-codegen --catalog fixtures/catalog/sample-retail-catalog.json \
  --out build/generated-demo --manifest codegen.manifest.json

pnpm exec 4d-codegen --catalog fixtures/catalog/sample-retail-catalog.json \
  --out build/generated-demo --check
```

Outputs are `models.ts`, `catalog.ts`, `datastore.ts`, `functions.ts` and `sync.ts`. `--seed` requires `--url` and exports `seed.json`; `--check` exits non-zero when generated files differ. `--password`/`-p` are deliberately rejected.

See the [codegen guide](../../docs/guides/codegen.md). The generated output has a compile test in the test suite.

```bash
pnpm --filter @miyako/4d-codegen build
```
