#!/usr/bin/env node
import { rm } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const targets = [
  "packages/4d-core/dist",
  "packages/nativescript-4d/dist",
  "packages/4d-offline/dist",
  "packages/4d-codegen/dist",
  "build",
  "coverage",
];
for (const target of targets) {
  await rm(resolve(root, target), { recursive: true, force: true });
}
console.log("Removed build outputs.");
