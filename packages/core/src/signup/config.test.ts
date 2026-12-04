import { describe, expect, it } from "vitest";
import { DEFAULT_SIGNUP_CAP, readGateConfig } from "./index.ts";

describe("readGateConfig: SIGNUP_CAP", () => {
  it("uses 200 when SIGNUP_CAP is not set (3.1)", () => {
    expect(DEFAULT_SIGNUP_CAP).toBe(200);
    expect(readGateConfig({}).cap).toBe(200);
  });

  it("treats an empty or blank SIGNUP_CAP as not set", () => {
    expect(readGateConfig({ SIGNUP_CAP: "" }).cap).toBe(200);
    expect(readGateConfig({ SIGNUP_CAP: "   " }).cap).toBe(200);
  });

  it("reads a non-negative integer", () => {
    expect(readGateConfig({ SIGNUP_CAP: "3" }).cap).toBe(3);
    expect(readGateConfig({ SIGNUP_CAP: "200" }).cap).toBe(200);
  });

  it("accepts 0, which waitlists everyone not on the allowlist", () => {
    expect(readGateConfig({ SIGNUP_CAP: "0" }).cap).toBe(0);
  });

  it("trims surrounding whitespace", () => {
    expect(readGateConfig({ SIGNUP_CAP: " 50\n" }).cap).toBe(50);
  });

  it.each(["abc", "-1", "-0", "1.5", "1e3", "0x10", "+5", "5 5", "Infinity"])(
    "fails at startup on %j",
    (value) => {
      expect(() => readGateConfig({ SIGNUP_CAP: value })).toThrow(
        /SIGNUP_CAP must be a non-negative integer/,
      );
    },
  );

  it("fails on a value beyond the safe integer range", () => {
    expect(() =>
      readGateConfig({ SIGNUP_CAP: "9007199254740993" }),
    ).toThrow(/SIGNUP_CAP must be a non-negative integer/);
  });
});

describe("readGateConfig: SIGNUP_ALLOWLIST", () => {
  it("is empty when unset or blank", () => {
    expect(readGateConfig({}).allowlist.size).toBe(0);
    expect(readGateConfig({ SIGNUP_ALLOWLIST: " , ,\n" }).allowlist.size).toBe(
      0,
    );
  });

  it("splits on commas and whitespace, trims, lower-cases and drops empty entries", () => {
    const { allowlist } = readGateConfig({
      SIGNUP_ALLOWLIST: " Judge@Example.com,,second@example.org \n THIRD@x.io,",
    });
    expect([...allowlist].sort()).toEqual([
      "judge@example.com",
      "second@example.org",
      "third@x.io",
    ]);
  });

  it("collapses duplicates that differ only in case", () => {
    const { allowlist } = readGateConfig({
      SIGNUP_ALLOWLIST: "a@x.io,A@X.IO",
    });
    expect([...allowlist]).toEqual(["a@x.io"]);
  });

  it("does not echo allowlist emails in the cap error", () => {
    let message = "";
    try {
      readGateConfig({ SIGNUP_CAP: "nope", SIGNUP_ALLOWLIST: "secret@x.io" });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/SIGNUP_CAP/);
    expect(message).not.toContain("secret@x.io");
  });
});
