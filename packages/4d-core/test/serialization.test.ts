import { describe, expect, it } from "vitest";
import {
  cloneValue,
  FourDDuration,
  FourDSerializationError,
  toWireValue,
} from "../src/index.js";

describe("wire serialization", () => {
  it("serializes dates, durations and binary values without silent coercion", () => {
    const date = new Date("2026-01-02T03:04:05.000Z");
    expect(toWireValue(date)).toBe("2026-01-02T03:04:05.000Z");
    expect(toWireValue(new FourDDuration(90))).toBe(90);
    expect(toWireValue(new Uint8Array([1, 2, 3]))).toEqual({ __base64: "AQID" });
    expect(() => toWireValue(Number.NaN)).toThrow(FourDSerializationError);
  });

  it("clones nested values without losing Date and Uint8Array instances", () => {
    const input = {
      at: new Date("2026-01-02T03:04:05.000Z"),
      bytes: new Uint8Array([9, 8, 7]),
      nested: { duration: new FourDDuration(12), list: [1, 2] },
    };
    const output = cloneValue(input);
    expect(output).not.toBe(input);
    expect(output.at).toBeInstanceOf(Date);
    expect(output.at.getTime()).toBe(input.at.getTime());
    expect(Array.from(output.bytes as Uint8Array)).toEqual([9, 8, 7]);
    expect(output.nested.duration).toBeInstanceOf(FourDDuration);
    expect(output.nested.list).toEqual([1, 2]);
  });
});
