import { describe, expect, it } from "vitest";
import { FourDConflictError, defaultErrorMapper } from "../src/index.js";

describe("HTTP error mapping", () => {
  it("maps stale stamp errors to a typed conflict and preserves diagnostics", () => {
    const error = defaultErrorMapper({
      status: 400,
      body: { __ERROR: { code: 2016, message: "Stamp does not match" } },
      operation: "update:Customer:1",
    });
    expect(error).toBeInstanceOf(FourDConflictError);
    expect(error.serverCode).toBe(2016);
    expect(error.status).toBe(400);
    expect(error.operation).toBe("update:Customer:1");
  });

  it("redacts obvious secrets from server error bodies", () => {
    const error = defaultErrorMapper({
      status: 401,
      body: { __ERROR: { message: "bad password", password: "super-secret" } },
      operation: "auth",
    });
    expect(JSON.stringify(error.responseBody)).not.toContain("super-secret");
  });
});
