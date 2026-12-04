import { decrypt, encrypt, newDataKey, type Aad } from "./index.ts";
import { crc32c, type KmsClient, type KmsDecryptRequest, type KmsEncryptRequest } from "./kms.ts";

/**
 * Test-only. A fake of Cloud KMS (the external dependency, not the unit under test), shared
 * by the KMS wrapper tests in this package and the repository tests in @inkwise/db. It keeps
 * one key per CryptoKeyVersion, encrypts with the primary version, and decrypts with
 * whichever version the ciphertext names, as KMS does. The version sits in byte 1 of the blob.
 */
const asAad = (aad: Uint8Array | string | null | undefined): Aad => ({
  userId: Buffer.from(aad ?? "").toString("utf8"),
  table: "",
  column: "",
  rowId: "",
});

export class FakeKms implements KmsClient {
  readonly versions = new Map<number, Buffer>([[1, newDataKey()]]);
  primary = 1;
  encryptRequests: KmsEncryptRequest[] = [];
  decryptRequests: KmsDecryptRequest[] = [];
  corruptCiphertextCrc = false;
  corruptPlaintextCrc = false;
  failWith: unknown = null;

  rotate() {
    this.primary += 1;
    this.versions.set(this.primary, newDataKey());
  }

  async encrypt(req: KmsEncryptRequest) {
    this.encryptRequests.push(req);
    if (this.failWith) throw this.failWith;
    const ciphertext = encrypt(
      this.versions.get(this.primary)!,
      Buffer.from(req.plaintext as Uint8Array),
      asAad(req.additionalAuthenticatedData),
      this.primary,
    );
    const crc = crc32c(ciphertext) + (this.corruptCiphertextCrc ? 1 : 0);
    return [
      {
        name: `${req.name}/cryptoKeyVersions/${this.primary}`,
        ciphertext,
        ciphertextCrc32c: { value: String(crc) },
        verifiedPlaintextCrc32c: true,
        verifiedAdditionalAuthenticatedDataCrc32c: true,
      },
    ] as const;
  }

  async decrypt(req: KmsDecryptRequest) {
    this.decryptRequests.push(req);
    if (this.failWith) throw this.failWith;
    const blob = Buffer.from(req.ciphertext as Uint8Array);
    const plaintext = decrypt(this.versions.get(blob[1]!)!, blob, asAad(req.additionalAuthenticatedData));
    const crc = crc32c(plaintext) + (this.corruptPlaintextCrc ? 1 : 0);
    return [{ plaintext, plaintextCrc32c: { value: crc } }] as const;
  }
}
