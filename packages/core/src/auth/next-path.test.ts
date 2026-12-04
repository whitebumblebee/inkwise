import { describe, expect, it } from "vitest";
import { DEFAULT_NEXT, safeNext } from "./next-path.ts";

describe("safeNext", () => {
  it("defaults to /write", () => {
    expect(DEFAULT_NEXT).toBe("/write");
  });

  it.each([
    "/write",
    "/write/0193a6e2-7c1d-7000-8000-000000000001",
    "/library?genre=blog&sort=updated",
    "/write/abc#para-3",
    "/settings/account?tab=methods#delete",
    "/progress/",
    "/sign-in-help", // not an auth route: only /sign-in and its sub-paths are
  ])("keeps the same-origin path %s unchanged", (path) => {
    expect(safeNext(path)).toBe(path);
  });

  it.each([
    [undefined],
    [null],
    [""],
    ["write"], // relative, no leading slash
    ["?next=/write"],
    ["#top"],
    ["//evil.example"],
    ["//evil.example/write"],
    ["///evil.example"],
    ["/\\evil.example"],
    ["\\\\evil.example"],
    ["/write\\..\\..\\evil"],
    ["javascript:alert(1)"],
    ["JavaScript:alert(1)"],
    ["data:text/html,hi"],
    ["https://evil.example/write"],
    ["http://evil.example"],
    ["https:/evil.example"],
    ["/%2F%2Fevil.example"],
    ["/%2f%2fevil.example"],
    ["/%5Cevil.example"],
    ["/%5cevil.example"],
    ["/%252F%252Fevil.example"], // double-encoded
    ["/\t/evil.example"], // URL parser strips tabs, giving //evil.example
    ["/\n/evil.example"],
    ["/\r/evil.example"],
    ["\t/write"],
    [" /write"],
    ["/write\u0000"],
    ["/sign-in"],
    ["/sign-in/"],
    ["/sign-in/check-email"],
    ["/sign-in?next=/write"],
    ["/SIGN-IN"],
    ["/api/auth"],
    ["/api/auth/signin/google"],
    ["/api/auth/callback/resend?token=x"],
    ["/API/Auth/session"],
    ["/%73ign-in"], // the router decodes the path before matching
    ["/%61pi/%61uth/"],
  ])("falls back to /write for %j", (value) => {
    expect(safeNext(value)).toBe("/write");
  });

  it("uses the first value when the query parameter repeats", () => {
    expect(safeNext(["/library", "//evil.example"])).toBe("/library");
    expect(safeNext(["//evil.example", "/library"])).toBe("/write");
    expect(safeNext([])).toBe("/write");
  });

  it("rejects very long values", () => {
    expect(safeNext(`/${"a".repeat(3000)}`)).toBe("/write");
  });
});
