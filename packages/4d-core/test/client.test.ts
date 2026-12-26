import { describe, expect, it } from "vitest";
import { createClient, FourDAuthError, FourDConflictError } from "../src/index.js";
import { FakeTransport, jsonResponse, lastRequest } from "./helpers/fake-transport.js";

function clientWith(handler: ConstructorParameters<typeof FakeTransport>[0], extra: Record<string, unknown> = {}) {
  const transport = new FakeTransport(handler);
  const client = createClient({
    baseUrl: "https://erp.example.com",
    transport,
    auth: { mode: "guest" },
    functionAllowlist: ["recalc", "rebuildDashboard"],
    ...extra,
  });
  return { client, transport };
}

describe("core client vertical slice", () => {
  it("queries, hydrates, tracks dirty attributes and saves with the current stamp", async () => {
    const { client, transport } = clientWith((request) => {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname.endsWith("/Customer")) {
        return jsonResponse({
          data: [{ __KEY: "1", __STAMP: 2, name: "Ada", active: true }],
          __COUNT: 2,
          __SENT: 1,
          __FIRST: 0,
        });
      }
      if (request.method === "POST" && url.searchParams.get("$method") === "update") {
        const payload = JSON.parse(request.body as string) as Record<string, unknown>;
        expect(payload).toMatchObject({ __KEY: "1", __STAMP: 2, name: "Grace" });
        return jsonResponse({ __KEY: "1", __STAMP: 3, name: "Grace", active: true });
      }
      throw new Error(`Unexpected request ${request.method} ${request.url}`);
    });

    const customer = client.dataClass<{ name: string; active: boolean }>("Customer");
    const selection = await customer.list({ top: 1 });
    expect(selection.count).toBe(2);
    expect(selection.length).toBe(1);
    const entity = selection.entities[0]!;
    expect(entity.key).toBe("1");
    expect(entity.isNew).toBe(false);
    expect(entity.dirtyAttributes).toEqual([]);
    (entity as unknown as { name: string }).name = "Grace";
    expect(entity.dirtyAttributes).toEqual(["name"]);
    expect(entity.baseValues().name).toBe("Ada");
    const saved = await entity.save();
    expect(saved.stamp).toBe(3);
    expect(saved.dirtyAttributes).toEqual([]);
    expect((saved as unknown as { name: string }).name).toBe("Grace");
    const save = lastRequest(transport);
    expect(save.method).toBe("POST");
    expect(save.url).toContain("$method=update");
  });

  it("loads and normalizes the catalog, then reuses it within the cache TTL", async () => {
    const { client, transport } = clientWith((request) => {
      const url = new URL(request.url);
      expect(url.pathname.endsWith("/$catalog/$all")).toBe(true);
      return jsonResponse({
        uniqId: "sample",
        version: "20.6.0",
        dataclasses: [{ name: "Customer", attributes: [{ name: "name", type: "string" }] }],
      });
    });
    const catalog = await client.catalog.load();
    expect(catalog.uniqId).toBe("sample");
    expect(catalog.dataClasses.map((item) => item.name)).toEqual(["Customer"]);
    expect(catalog.hash).toBeTruthy();
    await client.catalog.load();
    expect(transport.requests).toHaveLength(1);
  });

  it("serializes immutable query options and positional parameters", async () => {
    const { client, transport } = clientWith((request) => {
      const url = new URL(request.url);
      expect(url.searchParams.get("$filter")).toBe("name = :1 and active = true");
      expect(url.searchParams.get("$params")).toBe('["Ada"]');
      expect(url.searchParams.get("$top")).toBe("5");
      return jsonResponse({ data: [], __COUNT: 0, __SENT: 0, __FIRST: 0 });
    });
    const customer = client.dataClass<{ name: string }>("Customer");
    const query = customer.query().filter("name = :1 and active = true", ["Ada"]);
    const refined = query.top(5);
    expect(query !== refined).toBe(true);
    await refined.fetch();
    expect(transport.requests).toHaveLength(1);
  });

  it("invokes dataclass functions with a JSON argument array and unwraps result", async () => {
    const { client, transport } = clientWith((request) => {
      const url = new URL(request.url);
      expect(url.pathname.endsWith("/Customer/recalc")).toBe(true);
      expect(JSON.parse(request.body as string)).toEqual(["x", 2]);
      return jsonResponse({ result: 42 });
    });
    const result = await client.dataClass("Customer").call<number>("recalc", "x", 2);
    expect(result).toBe(42);
    expect(transport.requests[0]?.method).toBe("POST");
  });

  it("opens an entity set and falls back to the legacy release only on not-found", async () => {
    const { client, transport } = clientWith((request) => {
      const url = new URL(request.url);
      if (request.method === "GET" && url.searchParams.get("$method") === "entityset") {
        return jsonResponse({
          data: [{ __KEY: "1", __STAMP: 1, name: "Ada" }],
          __COUNT: 1,
          __SENT: 1,
          __FIRST: 0,
          __ENTITYSET: "https://erp.example.com/rest/Customer/$entityset/abc",
        });
      }
      if (request.method === "POST" && url.pathname.endsWith("/$release")) {
        expect(url.pathname).toBe("/rest/$entityset/$release");
        expect(JSON.parse(String(request.body))).toEqual(["abc"]);
        return jsonResponse({ __ERROR: { code: 1542, message: "not found" } }, 404);
      }
      if (request.method === "GET" && url.searchParams.get("$method") === "release") {
        return jsonResponse({ ok: true });
      }
      throw new Error(`Unexpected request ${request.method} ${request.url}`);
    });
    const customer = client.dataClass<{ name: string }>("Customer");
    const set = await customer.openEntitySet({ top: 1 });
    expect(set.id).toContain("$entityset/abc");
    await set.release();
    const releaseCalls = transport.requests.filter((request) => request.url.includes("release"));
    expect(releaseCalls).toHaveLength(2);
    expect(releaseCalls[0]?.method).toBe("POST");
    expect(new URL(releaseCalls[0]!.url).pathname).toBe("/rest/$entityset/$release");
    expect(releaseCalls[1]?.method).toBe("GET");
  });

  it("uses force-login and exposes typed conflict errors", async () => {
    const { client } = clientWith((request) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith("/$catalog/authentify")) {
        expect(JSON.parse(request.body as string)).toEqual([{ name: "ada", password: "secret" }]);
        return jsonResponse({ result: true }, 200, { "set-cookie": "session-4D=abc; Path=/rest; Secure; HttpOnly" });
      }
      if (request.method === "POST" && url.searchParams.get("$method") === "update") {
        return jsonResponse({ __ERROR: { code: 2016, message: "stale stamp" } }, 400);
      }
      if (url.pathname.endsWith("/$catalog/$all")) {
        return jsonResponse({ dataclasses: [{ name: "Customer", attributes: [{ name: "name", type: "string" }] }] });
      }
      throw new Error(`Unexpected request ${request.method} ${request.url}`);
    }, { auth: { mode: "forceLogin", functionName: "authentify" } });

    await client.auth.login({ name: "ada", password: "secret" });
    expect(client.auth.isAuthenticated).toBe(true);
    const customer = client.dataClass<{ name: string }>("Customer");
    await expect(customer.update({ __KEY: "1", __STAMP: 1 }, { name: "New" })).rejects.toBeInstanceOf(FourDConflictError);
  });

  it("refuses a refused login without leaking credentials", async () => {
    const { client } = clientWith(
      (request) => jsonResponse({ result: false }, 200),
      { auth: { mode: "forceLogin", functionName: "authentify" } },
    );
    let caught: unknown;
    try {
      await client.auth.login({ name: "ada", password: "secret-password" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FourDAuthError);
    expect(JSON.stringify(caught)).not.toContain("secret-password");
  });
});
