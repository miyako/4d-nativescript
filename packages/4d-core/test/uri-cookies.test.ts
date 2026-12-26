import { describe, expect, it } from "vitest";
import {
  cookieHeaderFor,
  FourDValidationError,
  snapshotCookieStore,
  MemoryCookieStore,
  parseSetCookie,
  selectCookies,
  UriBuilder,
} from "../src/index.js";

describe("UriBuilder", () => {
  it("encodes data class names and function paths while keeping 4D query syntax", () => {
    const uri = new UriBuilder("https://erp.example.com/app/", { restPath: "/rest" });
    expect(uri.entity("Order Lines", "42")).toBe("https://erp.example.com/app/rest/Order%20Lines(42)");
    expect(uri.catalogFunction("authentify")).toBe("https://erp.example.com/app/rest/$catalog/authentify");
    const query = uri.withQuery(uri.dataClass("Order Lines"), {
      $filter: "Status = :1",
      $params: JSON.stringify(["open"]),
      $top: 25,
      $skip: 0,
    });
    expect(query).toContain("Order%20Lines?");
    expect(query).toContain("$filter=Status%20%3D%20%3A1");
    expect(query).toContain("$params=%5B%22open%22%5D");
  });

  it("rejects insecure bases unless explicitly allowed and rejects traversal/absolute resources", () => {
    expect(() => new UriBuilder("http://localhost:8080")).toThrow(FourDValidationError);
    const uri = new UriBuilder("http://localhost:8080", { allowInsecureHttp: true });
    expect(uri.dataClass("Customer")).toBe("http://localhost:8080/rest/Customer");
    expect(() => uri.resolveResource("https://evil.example/rest/X")).toThrow(/stay on the configured server origin/);
    expect(() => uri.dataClass("../Admin")).toThrow(FourDValidationError);
    expect(() => uri.entity("Customer", "")).toThrow(FourDValidationError);
  });
});

describe("cookie handling", () => {
  it("parses attributes and selects cookies by path, secure flag and expiry", async () => {
    let now = 1_000_000;
    const parsed = parseSetCookie(
      "session-4D=abc; Path=/rest; Secure; HttpOnly; SameSite=Lax; Max-Age=3600",
      "https://erp.example.com",
      now,
    );
    expect(parsed).toMatchObject({
      name: "session-4D",
      value: "abc",
      path: "/rest",
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
    });
    expect(parsed?.expiresAt).toBe(now + 3600 * 1000);
    const store = new MemoryCookieStore(() => now);
    await store.setCookies("https://erp.example.com", [
      "session-4D=abc; Path=/rest; Secure; Max-Age=3600",
      "theme=dark; Path=/",
      "expired=x; Max-Age=0",
    ]);
    expect(await cookieHeaderFor(store, "https://erp.example.com/rest/Customer", now)).toBe("session-4D=abc; theme=dark");
    expect(await cookieHeaderFor(store, "http://erp.example.com/rest/Customer", now)).toBeUndefined();
    const httpsCookies = await store.getCookies("https://erp.example.com");
    expect(selectCookies(httpsCookies, "http://erp.example.com/rest/Customer", now).map((cookie) => cookie.name)).toEqual(["theme"]);
    now += 4_000_000;
    expect(await cookieHeaderFor(store, "https://erp.example.com/rest/Customer", now)).toBe("theme=dark");
  });

  it("isolates cookie jars by origin and supports snapshot persistence", async () => {
    const store = new MemoryCookieStore();
    await store.setCookies("https://a.example", ["x=1; Path=/"]);
    await store.setCookies("https://b.example", ["x=2; Path=/"]);
    expect(await cookieHeaderFor(store, "https://a.example/rest/X")).toBe("x=1");
    expect(await cookieHeaderFor(store, "https://b.example/rest/X")).toBe("x=2");
    const clone = new MemoryCookieStore();
    clone.importSnapshot(await snapshotCookieStore(store));
    expect(await cookieHeaderFor(clone, "https://a.example/rest/X")).toBe("x=1");
    await store.clear("https://a.example");
    expect(await cookieHeaderFor(store, "https://a.example/rest/X")).toBeUndefined();
    expect(await cookieHeaderFor(clone, "https://a.example/rest/X")).toBe("x=1");
  });
});
