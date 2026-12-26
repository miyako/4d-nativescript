import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeCatalog } from "@miyako/4d-core";
import { checkGeneration, generate, writeGeneration } from "../src/index.js";
import type { CodegenManifest } from "../src/index.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const fixture = resolve("fixtures/catalog/sample-retail-catalog.json");
const manifest: CodegenManifest = {
  version: 1,
  long64: "string",
  functions: [
    {
      name: "recalcCustomer",
      target: "Customer",
      scope: "entity",
      parameters: [{ name: "limit", type: "number", optional: true }],
      returns: "number",
    },
    {
      name: "rebuildDashboard",
      scope: "root",
      parameters: [{ name: "since", type: "string", optional: true }],
      returns: "number",
    },
  ],
  actions: [{ name: "recalculate", title: "Recalculate", scope: { dataClass: "Customer" }, queueable: true }],
  seeds: [{ name: "customers", dataClass: "Customer" }],
  syncScopes: [{ id: "customers", dataClass: "Customer", cursorField: "updatedAt" }],
};

async function loadCatalog() {
  return normalizeCatalog(JSON.parse(await readFile(fixture, "utf8")), Date.now());
}

describe("code generation", () => {
  it("emits deterministic typed models, datastore, functions and metadata", async () => {
    const catalog = await loadCatalog();
    const first = generate(catalog, manifest);
    const second = generate(catalog, manifest);
    expect(first.files).toEqual(second.files);
    expect(first.report.catalogHash).toBe(catalog.hash);
    expect(first.report.functions).toBe(2);
    expect(first.report.unknownTypes).toHaveLength(1);
    expect(first.files.map((file) => file.path)).toEqual([
      "models.ts",
      "catalog.ts",
      "datastore.ts",
      "functions.ts",
      "sync.ts",
    ]);
    expect(first.files.every((file) => file.content.startsWith("// @generated"))).toBe(true);
    const models = first.files.find((file) => file.path === "models.ts")!.content;
    expect(models).toContain("export interface Customer {");
    expect(models).toContain("ID: string;");
    expect(models).toContain("name: string;");
    expect(models).toContain("lifetime?: string;");
    expect(models).toContain("orders?: Array<DeferredReference | Order>;");
    expect(models).toContain("favouriteOrder?: DeferredReference | Order;");
    expect(models).toContain("Mystery?: unknown;");
    const functions = first.files.find((file) => file.path === "functions.ts")!.content;
    expect(functions).toContain('"Customer_recalcCustomer"(key: string, limit?: number): Promise<number>;');
    expect(functions).toContain("callOn<number>");
    const datastore = first.files.find((file) => file.path === "datastore.ts")!.content;
    expect(datastore).toContain('Customer: client.dataClass<Customer>("Customer")');
    const sync = first.files.find((file) => file.path === "sync.ts")!.content;
    expect(sync).toContain('"id": "customers"');
    expect(sync).toContain('"dataClass": "Customer"');
  });

  it("supports an explicit long64 number policy and reports precision warnings", async () => {
    const catalog = await loadCatalog();
    const result = generate(catalog, { ...manifest, long64: "number" });
    expect(result.files.find((file) => file.path === "models.ts")!.content).toContain("lifetime?: number;");
    expect(result.report.warnings.some((warning) => warning.includes("precision"))).toBe(true);
  });

  it("writes safely, refuses foreign files and detects drift", async () => {
    const catalog = await loadCatalog();
    const result = generate(catalog, manifest);
    const directory = await mkdtemp(join(tmpdir(), "4d-codegen-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const written = await writeGeneration(result, directory);
    expect(written.written.length).toBe(5);
    expect(written.unchanged).toEqual([]);
    expect((await writeGeneration(result, directory)).written).toEqual([]);
    expect((await writeGeneration(result, directory)).unchanged.length).toBe(5);
    expect(await checkGeneration(result, directory)).toEqual([]);
    await writeFile(join(directory, "functions.ts"), "// hand-authored\nexport {};\n", "utf8");
    await expect(writeGeneration(result, directory)).rejects.toThrow(/not marked as generated/);
    const after = await checkGeneration(result, directory);
    expect(after).toContain("functions.ts");
  });

  it("exports a seed snapshot using catalog scopes", async () => {
    const { exportSeed } = await import("../src/index.js");
    const catalog = await loadCatalog();
    const calls: string[] = [];
    const client = {
      dataClass: (name: string) => ({
        list: async () => {
          calls.push(name);
          const entity = { toWire: () => ({ __KEY: "1", __STAMP: 2, name: "Ada" }) };
          return {
            entities: [entity],
            count: 1,
            async *[Symbol.asyncIterator]() {
              yield entity;
            },
          };
        },
      }),
    };
    const seed = await exportSeed(client as never, catalog, manifest);
    expect(calls).toEqual(["Customer"]);
    expect(seed.catalogHash).toBe(catalog.hash);
    expect(seed.scopes[0]).toMatchObject({ name: "customers", dataClass: "Customer" });
    expect(seed.scopes[0]?.items[0]).toMatchObject({ __KEY: "1", name: "Ada" });
  });
});
