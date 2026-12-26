import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const violations = [];

async function files(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const output = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) output.push(...(await files(path)));
    else if (entry.name.endsWith(".ts")) output.push(path);
  }
  return output;
}

function checkImportText(project, source, pattern, message, allowedPath = () => false) {
  const file = relative(root, source);
  if (allowedPath(file)) return;
  const text = pattern.source;
  if (pattern.test(source)) {
    violations.push(`${file}: ${message} (${text})`);
  }
}

const core = await files(join(root, "packages/4d-core/src"));
for (const file of core) {
  const text = await readFile(file, "utf8");
  const imports = [...text.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?[^;\n]*?from\s+["']([^"']+)["']/g)].map((m) => m[1]);
  for (const specifier of imports) {
    if (specifier.startsWith("@nativescript") || specifier.startsWith("node:") || specifier.includes("sqlite")) {
      violations.push(`${relative(root, file)}: core must not import platform modules (${specifier})`);
    }
    if (specifier.startsWith("@miyako/4d-offline") || specifier.startsWith("@miyako/4d-codegen") || specifier === "nativescript-4d") {
      violations.push(`${relative(root, file)}: core must not depend on adapters (${specifier})`);
    }
  }
}

const offline = await files(join(root, "packages/4d-offline/src"));
for (const file of offline) {
  const rel = relative(root, file);
  const text = await readFile(file, "utf8");
  if (rel.includes("/drivers/") || rel.endsWith("/drivers/node-sqlite.ts")) continue;
  if (/(?:from\s+["']node:|require\(\s*["']node:|from\s+["'](?:better-)?sqlite|import\(\s*["']node:sqlite)/i.test(text)) {
    violations.push(`${rel}: offline main entry must not import Node-only or SQLite modules`);
  }
}

if (violations.length > 0) {
  console.error("Architecture lint failed:\n" + violations.map((line) => `  - ${line}`).join("\n"));
  process.exitCode = 1;
} else {
  console.log("Architecture lint passed.");
}
