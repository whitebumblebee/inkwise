import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  decrypt,
  decryptText,
  encrypt,
  LocalKeyWrapper,
  newDataKey,
  DecryptError,
} from "./index.ts";

const aad = {
  userId: "u1",
  table: "document",
  column: "title_enc",
  rowId: "d1",
};

describe("envelope encryption", () => {
  it("round-trips any text", () => {
    const dek = newDataKey();
    fc.assert(
      fc.property(fc.string(), (s) => {
        expect(decryptText(dek, encrypt(dek, s, aad), aad)).toBe(s);
      }),
    );
  });

  it("never contains the plaintext", () => {
    const dek = newDataKey();
    fc.assert(
      fc.property(fc.string({ minLength: 8 }), (s) => {
        expect(encrypt(dek, s, aad).includes(Buffer.from(s, "utf8"))).toBe(
          false,
        );
      }),
    );
  });

  it("fails if the ciphertext is moved to another user, row or column", () => {
    const dek = newDataKey();
    const blob = encrypt(dek, "my draft", aad);
    for (const moved of [
      { ...aad, userId: "u2" },
      { ...aad, rowId: "d2" },
      { ...aad, column: "intent_enc" },
    ]) {
      expect(() => decrypt(dek, blob, moved)).toThrow(DecryptError);
    }
  });

  it("fails with another user's key, and the error never contains the text", () => {
    const blob = encrypt(newDataKey(), "Ravi's secret chapter", aad);
    try {
      decrypt(newDataKey(), blob, aad);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(DecryptError);
      expect(String(e)).not.toContain("Ravi");
    }
  });

  it("wraps and unwraps a data key with the local KEK", async () => {
    const w = new LocalKeyWrapper(newDataKey());
    const dek = newDataKey();
    expect((await w.unwrap(await w.wrap(dek), 1)).equals(dek)).toBe(true);
  });
});
