import { describe, expect, it } from "vitest";
import { MemorySecureStore } from "../src/secure-storage/secure-store.js";
import { createSecureStorageAdapter } from "../src/secure-storage/secure-store.js";
import { PersistentCookieStore, SecureSessionPersistence } from "../src/secure-storage/persistence.js";

describe("NativeScript persistence adapters", () => {
  it("persists cookies across adapter instances and clears them safely", async () => {
    const secure = new MemorySecureStore();
    const first = new PersistentCookieStore(secure, "app");
    await first.setCookies("https://erp.example.com", ["session-4D=abc; Path=/rest; Secure; HttpOnly"]);
    const restored = new PersistentCookieStore(secure, "app");
    const cookies = await restored.getCookies("https://erp.example.com");
    expect(cookies).toMatchObject([{ name: "session-4D", value: "abc", path: "/rest", secure: true }]);
    await restored.clear("https://erp.example.com");
    expect(await new PersistentCookieStore(secure, "app").getCookies("https://erp.example.com")).toEqual([]);
  });

  it("partitions session snapshots by server and explicit user", async () => {
    const secure = new MemorySecureStore();
    const persistence = new SecureSessionPersistence(secure, "app");
    await persistence.save("erp", "ada", { version: 1, state: "authenticated", userId: "ada" });
    await persistence.save("erp", "grace", { version: 1, state: "authenticated", userId: "grace" });
    expect((await persistence.load("erp", "ada"))?.userId).toBe("ada");
    expect((await persistence.load("erp", "grace"))?.userId).toBe("grace");
    expect(await persistence.load("other", "ada")).toBeNull();
    await persistence.clear("erp", "ada");
    expect(await persistence.load("erp", "ada")).toBeNull();
    expect((await persistence.load("erp", "grace"))?.userId).toBe("grace");
  });

  it("delegates the optional secure-storage peer with a namespace", async () => {
    const map = new Map<string, string>();
    const calls: string[] = [];
    const store = createSecureStorageAdapter({
      service: "com.example.erp",
      storage: {
        async get(options) {
          calls.push(`get:${options.service}`);
          return map.get(options.key) ?? null;
        },
        async set(options) {
          calls.push(`set:${options.service}`);
          map.set(options.key, options.value);
          return true;
        },
        async remove(options) {
          map.delete(options.key);
          return true;
        },
        async removeAll() {
          map.clear();
          return true;
        },
      },
    });
    await store.set("session", "value");
    expect(await store.get("session")).toBe("value");
    await store.remove("session");
    expect(await store.get("session")).toBeNull();
    expect(calls).toContain("set:com.example.erp");
  });
});
