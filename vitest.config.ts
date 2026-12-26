import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { defineConfig } from "vitest/config";

const root = dirname(fileURLToPath(import.meta.url));
const src = (path: string) => resolve(root, path);

export default defineConfig({
  resolve: {
    alias: {
      "@miyako/4d-core": src("packages/4d-core/src/index.ts"),
      "nativescript-4d": src("packages/nativescript-4d/src/index.ts"),
      "@miyako/4d-offline/node": src("packages/4d-offline/src/drivers/node-sqlite.ts"),
      "@miyako/4d-offline": src("packages/4d-offline/src/index.ts"),
      "@miyako/4d-codegen": src("packages/4d-codegen/src/index.ts"),
      "@nativescript/secure-storage": src("packages/nativescript-4d/test/helpers/secure-storage-stub.ts"),
    },
  },
  test: {
    include: ["packages/*/test/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    pool: "forks",
    coverage: {
      reporter: ["text", "html"],
    },
  },
});
