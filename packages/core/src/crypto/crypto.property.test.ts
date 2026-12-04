import { createDecipheriv } from "node:crypto";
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

  it("wraps and unwraps a data key with the local KEK and returns its key version", async () => {
    const w = new LocalKeyWrapper(newDataKey());
    const dek = newDataKey();
    const { wrapped, keyVersion } = await w.wrap(dek, { userId: "u1" });
    expect(keyVersion).toBe(1);
    expect(
      (await w.unwrap(wrapped, keyVersion, { userId: "u1" })).equals(dek),
    ).toBe(true);
  });
  it("wraps locally with the same AAD as KmsKeyWrapper: user_key|<userId>", async () => {
    const kek = newDataKey();
    const dek = newDataKey();
    const { wrapped } = await new LocalKeyWrapper(kek).wrap(dek, {
      userId: "u1",
    });
    // Open the blob by hand ([format][key version][iv 12][tag 16][data]) with exactly that AAD.
    const d = createDecipheriv("aes-256-gcm", kek, wrapped.subarray(2, 14));
    d.setAAD(Buffer.from("user_key|u1", "utf8"));
    d.setAuthTag(wrapped.subarray(14, 30));
    const opened = Buffer.concat([d.update(wrapped.subarray(30)), d.final()]);
    expect(opened.equals(dek)).toBe(true);
  });
  it("binds a locally wrapped data key to its user", async () => {
    const w = new LocalKeyWrapper(newDataKey());
    const { wrapped, keyVersion } = await w.wrap(newDataKey(), {
      userId: "u1",
    });
    await expect(
      w.unwrap(wrapped, keyVersion, { userId: "u2" }),
    ).rejects.toThrow(DecryptError);
  });
});
