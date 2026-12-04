import { describe, expect, it } from "vitest";
import { parseEmail } from "./email.ts";

describe("parseEmail", () => {
  it.each([
    ["name@example.com", "name@example.com"],
    ["  name@example.com  ", "name@example.com"],
    ["\tname@example.com\n", "name@example.com"],
    ["Name.Surname@Example.CO.IN", "name.surname@example.co.in"],
    ["first+tag@gmail.com", "first+tag@gmail.com"],
  ])("accepts %j as %s", (raw, email) => {
    expect(parseEmail(raw)).toEqual({ ok: true, email });
  });

  it.each([
    [""],
    ["   "],
    ["name"],
    ["name@"],
    ["@example.com"],
    ["name@example"],
    ["name@@example.com"],
    ["name example@example.com"],
    ["name@exa mple.com"],
    ["name\t@example.com"],
    ["name@example.com\nbcc@evil.example"],
    [".name@example.com"],
    ["na..me@example.com"],
    ["name@-example.com"],
    ["name@example.c"],
    [`${"a".repeat(250)}@example.com`], // over 254 characters
  ])("rejects %j with the design copy", (raw) => {
    expect(parseEmail(raw)).toEqual({
      ok: false,
      message: "Enter an email address like name@example.com.",
    });
  });

  it.each([[undefined], [null], [42], [{}], [["name@example.com"]]])(
    "rejects the non-string %j",
    (raw) => {
      expect(parseEmail(raw).ok).toBe(false);
    },
  );
});
