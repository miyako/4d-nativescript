#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  createClient,
  FourDError,
  normalizeCatalog,
  type FourDClient,
  type FourDCatalog,
} from "@miyako/4d-core";
import { generate, generatedFileSummary } from "./generate.js";
import type { CodegenManifest } from "./manifest.js";
import { NodeFetchTransport } from "./node-transport.js";
import { checkGeneration, exportSeed, writeGeneration, writeSeed } from "./output.js";

const VERSION = "0.1.0";

interface CliOptions {
  url?: string;
  catalogFile?: string;
  out?: string;
  manifestFile?: string;
  auth: "guest" | "forceLogin" | "directory";
  seed: boolean;
  force: boolean;
  check: boolean;
  insecure: boolean;
  long64?: "string" | "number";
  usernameEnv: string;
  passwordEnv: string;
}

function usage(): string {
  return `4d-codegen ${VERSION}
Generate typed DataClasses and a typed client facade from a 4D catalog.

Usage:
  4d-codegen --url https://host --out src/generated/4d [options]
  4d-codegen --catalog catalog.json --out src/generated/4d [options]

Options:
  --url URL            4D server base URL (or FOURD_URL)
  --catalog FILE       Read a saved raw catalog JSON instead of contacting a server
  --out DIR            Output directory (required)
  --manifest FILE      Optional 4d.codegen.json manifest
  --auth MODE          guest | forceLogin | directory (default guest)
  --seed               Export manifest-declared seed scopes to seed.json
  --force              Overwrite files not marked as generated
  --check              Exit non-zero when generated files differ; writes nothing
  --insecure           Permit plain HTTP for a development server
  --long64 string|number
  --username-env NAME  Environment variable holding the username (default FOURD_USERNAME)
  --password-env NAME  Environment variable holding the password (default FOURD_PASSWORD)
  --help, --version

Passwords are never accepted as command-line arguments. Set FOURD_USERNAME and
FOURD_PASSWORD (or the variables named above) in the environment.`;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    auth: (process.env.FOURD_AUTH as CliOptions["auth"] | undefined) ?? "guest",
    seed: false,
    force: false,
    check: false,
    insecure: false,
    usernameEnv: "FOURD_USERNAME",
    passwordEnv: "FOURD_PASSWORD",
  };
  const valueFlags = new Set([
    "--url",
    "--catalog",
    "--out",
    "--manifest",
    "--auth",
    "--long64",
    "--username-env",
    "--password-env",
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    let arg = argv[index]!;
    let inline: string | undefined;
    if (arg.startsWith("--") && arg.includes("=")) {
      const split = arg.indexOf("=");
      inline = arg.slice(split + 1);
      arg = arg.slice(0, split);
    }
    if (arg === "--password" || arg === "-p") {
      throw new Error("Passwords are not accepted as command-line arguments; use an environment variable");
    }
    if (arg === "--help" || arg === "-h") {
      process.stdout.write(`${usage()}\n`);
      process.exit(0);
    }
    if (arg === "--version" || arg === "-v") {
      process.stdout.write(`${VERSION}\n`);
      process.exit(0);
    }
    const takeValue = (): string => {
      if (inline !== undefined) return inline;
      const next = argv[index + 1];
      if (!next || next.startsWith("--")) throw new Error(`${arg} requires a value`);
      index += 1;
      return next;
    };
    switch (arg) {
      case "--url":
        options.url = takeValue();
        break;
      case "--catalog":
        options.catalogFile = takeValue();
        break;
      case "--out":
        options.out = takeValue();
        break;
      case "--manifest":
        options.manifestFile = takeValue();
        break;
      case "--auth": {
        const mode = takeValue();
        if (mode !== "guest" && mode !== "forceLogin" && mode !== "directory") {
          throw new Error(`Unsupported auth mode ${mode}`);
        }
        options.auth = mode;
        break;
      }
      case "--long64": {
        const mode = takeValue();
        if (mode !== "string" && mode !== "number") throw new Error("--long64 must be string or number");
        options.long64 = mode;
        break;
      }
      case "--username-env":
        options.usernameEnv = takeValue();
        break;
      case "--password-env":
        options.passwordEnv = takeValue();
        break;
      case "--seed":
        options.seed = true;
        break;
      case "--force":
        options.force = true;
        break;
      case "--check":
        options.check = true;
        break;
      case "--insecure":
        options.insecure = true;
        break;
      default:
        throw new Error(`Unknown option ${arg}`);
    }
  }
  if (!options.out) throw new Error("--out is required");
  if (!options.url && !options.catalogFile) {
    throw new Error("Provide --url or --catalog");
  }
  if (options.seed && options.check) throw new Error("--seed and --check cannot be combined");
  if (options.seed && !options.url) throw new Error("--seed requires --url (a catalog file has no server data)");
  return options;
}

async function readManifest(path: string | undefined): Promise<CodegenManifest> {
  if (!path) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(resolve(path), "utf8"));
  } catch (error) {
    throw new Error(`Could not read manifest ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Manifest must be a JSON object");
  }
  return parsed as CodegenManifest;
}

async function catalogFromFile(path: string): Promise<FourDCatalog> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(resolve(path), "utf8"));
  } catch (error) {
    throw new Error(`Could not read catalog ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return normalizeCatalog(parsed);
}

async function catalogFromServer(options: CliOptions): Promise<{ catalog: FourDCatalog; client: FourDClient }> {
  const username = process.env[options.usernameEnv];
  const password = process.env[options.passwordEnv];
  if (options.auth !== "guest" && (!username || !password)) {
    throw new Error(`${options.auth} authentication requires ${options.usernameEnv} and ${options.passwordEnv}`);
  }
  const auth =
    options.auth === "guest"
      ? ({ mode: "guest" } as const)
      : options.auth === "directory"
        ? ({ mode: "directory" } as const)
        : ({ mode: "forceLogin", functionName: "authentify" } as const);
  const client = createClient({
    baseUrl: options.url!,
    transport: new NodeFetchTransport(),
    auth,
    functionAllowlist: ["authentify"],
    applicationId: "4d-codegen",
    ...(options.insecure ? { allowInsecureHttp: true } : {}),
  });
  if (options.auth !== "guest") {
    await client.auth.login({ name: username!, password: password! });
  }
  const catalog = await client.catalog.load({ force: true });
  return { catalog, client };
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const manifest = await readManifest(options.manifestFile);
  if (options.long64) manifest.long64 = options.long64;

  let catalog: FourDCatalog;
  let client: FourDClient | undefined;
  if (options.catalogFile) {
    catalog = await catalogFromFile(options.catalogFile);
  } else {
    const loaded = await catalogFromServer(options);
    catalog = loaded.catalog;
    client = loaded.client;
  }

  const result = generate(catalog, manifest);
  if (options.check) {
    const drifted = await checkGeneration(result, options.out!);
    process.stdout.write(`${generatedFileSummary(result)}\n`);
    if (drifted.length > 0) {
      process.stderr.write(`Generated files are out of date: ${drifted.join(", ")}\n`);
      process.exitCode = 1;
    } else {
      process.stdout.write("Generated files are up to date.\n");
    }
    return;
  }

  const written = await writeGeneration(result, options.out!, { force: options.force });
  process.stdout.write(
    `${generatedFileSummary(result)}\nWrote ${written.written.length} file(s); ${written.unchanged.length} unchanged.\n`,
  );
  for (const file of written.written) process.stdout.write(`  ${file}\n`);

  if (options.seed && client) {
    const seed = await exportSeed(client, catalog, manifest);
    const target = await writeSeed(seed, options.out!, { force: options.force });
    process.stdout.write(`Seed: ${target} (${seed.scopes.length} scope(s))\n`);
  }
  await client?.dispose();
}

main().catch((error: unknown) => {
  if (error instanceof FourDError) {
    process.stderr.write(`4d-codegen: ${error.message}\n`);
    if (error.serverCode !== undefined) process.stderr.write(`server code: ${error.serverCode}\n`);
  } else {
    process.stderr.write(`4d-codegen: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  process.exitCode = 2;
});
