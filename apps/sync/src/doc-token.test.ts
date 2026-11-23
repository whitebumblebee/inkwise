import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { signDocToken, verifyDocToken } from "./doc-token.ts";

const secret = "s".repeat(32);
const now = 1_800_000_000_000;
const t = Math.floor(now / 1000);
const good = { sub: "user-a", doc: "doc-1", iat: t, exp: t + 300 };

describe("document tokens", () => {
  it("accepts a fresh token for its own document", () => {
    expect(verifyDocToken(signDocToken(good, secret), secret, now)).toEqual(good);
  });

  it("rejects expired, too-long-lived, wrongly signed and unsigned tokens", () => {
    expect(verifyDocToken(signDocToken({ ...good, exp: t - 1 }, secret), secret, now)).toBeNull();
    expect(verifyDocToken(signDocToken({ ...good, exp: t + 3600 }, secret), secret, now)).toBeNull();
    expect(verifyDocToken(signDocToken(good, "x".repeat(32)), secret, now)).toBeNull();
    const [h, b] = signDocToken(good, secret).split(".");
    expect(verifyDocToken(`${h}.${b}.`, secret, now)).toBeNull();
  });

  it("fails closed when the server has no secret", () => {
    expect(verifyDocToken(signDocToken(good, ""), "", now)).toBeNull();
  });

  it("any change to the claims invalidates the signature (user A can't become user B)", () => {
    const token = signDocToken(good, secret);
    const [h, , s] = token.split(".");
    fc.assert(
      fc.property(fc.string({ minLength: 1 }), (other) => {
        fc.pre(other !== good.sub);
        const forged = Buffer.from(JSON.stringify({ ...good, sub: other })).toString("base64url");
        expect(verifyDocToken(`${h}.${forged}.${s}`, secret, now)).toBeNull();
      }),
    );
  });

  it("never throws on garbage input", () => {
    fc.assert(
      fc.property(fc.string(), (junk) => {
        expect(verifyDocToken(junk, secret, now)).toBeNull();
      }),
    );
  });
});
