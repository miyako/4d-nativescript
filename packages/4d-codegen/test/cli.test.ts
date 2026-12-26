import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const run = promisify(execFile);
const root = resolve(".");
const cli = resolve("packages/4d-codegen/dist/cli.js");
const tsc = resolve("node_modules/typescript/bin/tsc");
const catalog = resolve("fixtures/catalog/sample-retail-catalog.json");
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function invoke(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const result = await run(process.execPath, [cli, ...args], { cwd: root });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    return { code: typeof failed.code === "number" ? failed.code : 1, stdout: failed.stdout ?? "", stderr: failed.stderr ?? "" };
  }
}

describe.skipIf(!existsSync(cli))("codegen CLI", () => {
  it("generates deterministic files, checks drift, compiles output and rejects a visible password", async () => {
    const directory = await mkdtemp(join(tmpdir(), "4d-cli-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const manifestPath = join(directory, "manifest.json");
    const out = join(directory, "generated");
    await writeFile(
      manifestPath,
      JSON.stringify({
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
        ],
        actions: [{ name: "recalculate", title: "Recalculate" }],
        seeds: [{ name: "customers", dataClass: "Customer" }],
        syncScopes: [{ id: "customers", dataClass: "Customer" }],
      }),
    );
    const generated = await invoke(["--catalog", catalog, "--manifest", manifestPath, "--out", out]);
    expect(generated.code, generated.stderr).toBe(0);
    expect(await readFile(join(out, "models.ts"), "utf8")).toContain("export interface Customer");
    const checked = await invoke(["--catalog", catalog, "--manifest", manifestPath, "--out", out, "--check"]);
    expect(checked.code, checked.stderr).toBe(0);

    const tsconfig = join(directory, "tsconfig.json");
    await writeFile(join(directory, "package.json"), JSON.stringify({ type: "module" }));
    await writeFile(
      tsconfig,
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          baseUrl: ".",
          paths: { "@miyako/4d-core": [resolve("packages/4d-core/src/index.ts")] },
        },
        include: ["generated/**/*.ts"],
      }),
    );
    const compiled = await run(process.execPath, [tsc, "-p", tsconfig], { cwd: directory });
    expect(compiled.stdout).toBe("");

    await writeFile(join(out, "functions.ts"), "// hand edit\nexport {};\n");
    const drifted = await invoke(["--catalog", catalog, "--manifest", manifestPath, "--out", out, "--check"]);
    expect(drifted.code).toBe(1);
    expect(drifted.stderr).toContain("out of date");

    const rejected = await invoke(["--catalog", catalog, "--password", "visible-secret", "--out", out]);
    expect(rejected.code).not.toBe(0);
    expect(rejected.stderr).toContain("Passwords are not accepted");
  });
});
