import { describe, expect, it } from "vitest";
import { canDelete } from "./confirm.ts";

describe("canDelete", () => {
  const email = "Asha.Rao@Example.com";

  it.each([
    "Asha.Rao@Example.com",
    "asha.rao@example.com",
    "ASHA.RAO@EXAMPLE.COM",
    "  asha.rao@example.com  ",
    "\tasha.rao@example.com\n",
  ])("is true for %j", (typed) => {
    expect(canDelete(email, typed)).toBe(true);
  });

  it.each([
    "",
    "   ",
    "asha.rao@example.co",
    "asha.rao@example.com.",
    "asharao@example.com",
    "asha.rao @example.com",
    "asha.rao@example.com x",
    "Asha",
  ])("is false for %j", (typed) => {
    expect(canDelete(email, typed)).toBe(false);
  });

  it("does not trim the account email, only the typed value", () => {
    expect(canDelete(" asha@example.com", "asha@example.com")).toBe(false);
  });
});
