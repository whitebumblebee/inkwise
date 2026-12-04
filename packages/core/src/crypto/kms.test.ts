import { describe, expect, it } from "vitest";
import { FakeKms } from "./fake-kms.ts";
import { newDataKey } from "./index.ts";
import { crc32c, KeysUnavailableError, KmsKeyWrapper } from "./kms.ts";

const KEY = "projects/p/locations/asia-southeast1/keyRings/inkwise/cryptoKeys/staging-dek-wrap";
const USER = "0190f3a2-0000-7000-8000-000000000001";

const grpcError = (code: number, details: string) => Object.assign(new Error(`${code} ${details}`), { code, details });

describe("crc32c", () => {
  it("matches the Castagnoli check value", () => {
    expect(crc32c(Buffer.from("123456789"))).toBe(0xe3069283);
    expect(crc32c(Buffer.alloc(0))).toBe(0);
  });
});

describe("KmsKeyWrapper", () => {
  it("sends the CryptoKey name, the data key and the AAD user_key|<userId>, with checksums", async () => {
    const kms = new FakeKms();
    const dek = newDataKey();
    await new KmsKeyWrapper(KEY, kms).wrap(dek, { userId: USER });
    const [req] = kms.encryptRequests;
    expect(req!.name).toBe(KEY);
    expect(Buffer.from(req!.plaintext as Uint8Array).equals(dek)).toBe(true);
    expect(Buffer.from(req!.additionalAuthenticatedData as Uint8Array).toString()).toBe(`user_key|${USER}`);
    expect(Number(req!.plaintextCrc32c?.value)).toBe(crc32c(dek));
    expect(Number(req!.additionalAuthenticatedDataCrc32c?.value)).toBe(crc32c(Buffer.from(`user_key|${USER}`)));
  });

  it("returns the key version parsed from the response name and round-trips the key", async () => {
    const kms = new FakeKms();
    kms.rotate();
    kms.rotate(); // primary is version 3
    const w = new KmsKeyWrapper(KEY, kms);
    const dek = newDataKey();
    const { wrapped, keyVersion } = await w.wrap(dek, { userId: USER });
    expect(keyVersion).toBe(3);
    expect(wrapped.includes(dek)).toBe(false);
    expect((await w.unwrap(wrapped, keyVersion, { userId: USER })).equals(dek)).toBe(true);
    expect(kms.decryptRequests[0]!.name).toBe(KEY);
    expect(Buffer.from(kms.decryptRequests[0]!.additionalAuthenticatedData as Uint8Array).toString()).toBe(
      `user_key|${USER}`,
    );
  });

  it("still unwraps a key wrapped under an older enabled version after rotation", async () => {
    const kms = new FakeKms();
    const w = new KmsKeyWrapper(KEY, kms);
    const dek = newDataKey();
    const old = await w.wrap(dek, { userId: USER });
    kms.rotate();
    expect(old.keyVersion).toBe(1);
    expect((await w.wrap(newDataKey(), { userId: USER })).keyVersion).toBe(2);
    expect((await w.unwrap(old.wrapped, old.keyVersion, { userId: USER })).equals(dek)).toBe(true);
  });

  it("does not unwrap another user's wrapped key (AAD binds it to the user)", async () => {
    const kms = new FakeKms();
    const w = new KmsKeyWrapper(KEY, kms);
    const { wrapped, keyVersion } = await w.wrap(newDataKey(), { userId: USER });
    await expect(w.unwrap(wrapped, keyVersion, { userId: "someone-else" })).rejects.toThrow();
  });

  it("rejects a wrap whose ciphertext checksum does not match", async () => {
    const kms = new FakeKms();
    kms.corruptCiphertextCrc = true;
    await expect(new KmsKeyWrapper(KEY, kms).wrap(newDataKey(), { userId: USER })).rejects.toBeInstanceOf(
      KeysUnavailableError,
    );
  });

  it("rejects an unwrap whose plaintext checksum does not match", async () => {
    const kms = new FakeKms();
    const w = new KmsKeyWrapper(KEY, kms);
    const { wrapped, keyVersion } = await w.wrap(newDataKey(), { userId: USER });
    kms.corruptPlaintextCrc = true;
    await expect(w.unwrap(wrapped, keyVersion, { userId: USER })).rejects.toBeInstanceOf(KeysUnavailableError);
  });

  it("rejects a response for a different CryptoKey", async () => {
    const kms = new FakeKms();
    const w = new KmsKeyWrapper(KEY, kms);
    kms.encrypt = async (req) => {
      const [res] = await FakeKms.prototype.encrypt.call(kms, req);
      return [{ ...res, name: `${KEY}-other/cryptoKeyVersions/1` }] as const;
    };
    await expect(w.wrap(newDataKey(), { userId: USER })).rejects.toBeInstanceOf(KeysUnavailableError);
  });

  it("maps UNAVAILABLE to keys_unavailable with no key material in the message", async () => {
    const kms = new FakeKms();
    const w = new KmsKeyWrapper(KEY, kms);
    const dek = newDataKey();
    const { wrapped, keyVersion } = await w.wrap(dek, { userId: USER });
    kms.failWith = grpcError(14, `No connection established; last payload ${wrapped.toString("base64")}`);
    for (const call of [() => w.wrap(dek, { userId: USER }), () => w.unwrap(wrapped, keyVersion, { userId: USER })]) {
      const e = await call().then(
        () => expect.unreachable(),
        (err: unknown) => err,
      );
      expect(e).toBeInstanceOf(KeysUnavailableError);
      expect((e as KeysUnavailableError).code).toBe("keys_unavailable");
      const text = `${String(e)} ${(e as Error).stack ?? ""} ${JSON.stringify(e)}`;
      for (const secret of [dek, wrapped]) {
        expect(text).not.toContain(secret.toString("base64"));
        expect(text).not.toContain(secret.toString("hex"));
      }
    }
  });

  it("maps deadline, internal, HTTP 5xx and network errors to keys_unavailable", async () => {
    for (const err of [
      grpcError(4, "Deadline exceeded"),
      grpcError(13, "Internal"),
      Object.assign(new Error("Service Unavailable"), { code: 503 }),
      Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    ]) {
      const kms = new FakeKms();
      kms.failWith = err;
      await expect(new KmsKeyWrapper(KEY, kms).wrap(newDataKey(), { userId: USER })).rejects.toBeInstanceOf(
        KeysUnavailableError,
      );
    }
  });

  it("does not hide configuration errors such as PERMISSION_DENIED as keys_unavailable", async () => {
    const kms = new FakeKms();
    kms.failWith = grpcError(7, "Permission denied on resource");
    const e = await new KmsKeyWrapper(KEY, kms).wrap(newDataKey(), { userId: USER }).then(
      () => expect.unreachable(),
      (err: unknown) => err,
    );
    expect(e).not.toBeInstanceOf(KeysUnavailableError);
    expect(e).toBe(kms.failWith);
  });

  it("refuses a key name that is not a CryptoKey", () => {
    expect(() => new KmsKeyWrapper(`${KEY}/cryptoKeyVersions/1`, new FakeKms())).toThrow(/CryptoKey/);
    expect(() => new KmsKeyWrapper("staging-dek-wrap", new FakeKms())).toThrow(/CryptoKey/);
  });
});
