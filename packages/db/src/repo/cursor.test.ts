import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor } from "./cursor.ts";

// Requirement 6.10: a cursor for the next page; a bad cursor means the first page.
const id = "0190f5a0-0000-7000-8000-00000000000a";

describe("cursor", () => {
  it("round-trips the sort key, keeping microseconds", () => {
    const key = { at: "2026-11-01T00:00:00.000003Z", id };
    const encoded = encodeCursor(key);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(encoded)).toEqual(key);
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["not base64 JSON", "%%%"],
    ["JSON of the wrong shape", Buffer.from('{"a":1}').toString("base64url")],
    ["a bad id", Buffer.from(JSON.stringify(["2026-11-01T00:00:00.000000Z", "x"])).toString("base64url")],
    ["a bad time", Buffer.from(JSON.stringify(["yesterday", id])).toString("base64url")],
    ["an impossible date", Buffer.from(JSON.stringify(["2026-13-45T00:00:00.000000Z", id])).toString("base64url")],
  ])("decodes %s as the first page (null)", (_label, value) => {
    expect(decodeCursor(value)).toBeNull();
  });
});
