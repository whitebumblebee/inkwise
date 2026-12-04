import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Suggestion } from "../contracts/index.ts";
import { newDataKey, quoteHash } from "./index.ts";

describe("quoteHash (design §2, Requirement 11.1)", () => {
  const dek = newDataKey();

  it("is 64 lowercase hex characters, as the Suggestion contract requires", () => {
    const h = quoteHash(dek, "more comments then");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(Suggestion.shape.quote_hash.safeParse(h).success).toBe(true);
  });

  it("is stable for the same key and quote", () => {
    expect(quoteHash(dek, "then")).toBe(quoteHash(Buffer.from(dek), "then"));
  });

  it("differs per key and per quote", () => {
    expect(quoteHash(dek, "then")).not.toBe(quoteHash(newDataKey(), "then"));
    expect(quoteHash(dek, "then")).not.toBe(quoteHash(dek, "than"));
  });

  it("is keyed: it is not the plain SHA-256 of the quote and contains no plaintext", () => {
    const quote = "then";
    const h = quoteHash(dek, quote);
    expect(h).not.toBe(createHash("sha256").update(quote).digest("hex"));
    expect(h).not.toContain(quote);
    expect(h).not.toContain(Buffer.from(quote).toString("hex"));
  });

  it("rejects a key that is not 32 bytes", () => {
    expect(() => quoteHash(Buffer.alloc(16), "then")).toThrow(/32 bytes/);
  });
});
