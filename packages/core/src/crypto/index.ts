import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Envelope encryption for user text at rest (tech.md "Encryption").
 * Each user has a 256-bit data key (DEK). The DEK is stored only wrapped by a key
 * encryption key (KEK): Cloud KMS when deployed (spec 01 adds KmsKeyWrapper), a local
 * key in development. Ciphertext layout: [version 1][key version 1][iv 12][tag 16][data].
 * The AAD binds a ciphertext to its user, table, column and row, so it can't be moved.
 */
const FORMAT = 1;

export interface KeyWrapper {
  readonly keyVersion: number;
  wrap(dek: Buffer): Promise<Buffer>;
  unwrap(wrapped: Buffer, keyVersion: number): Promise<Buffer>;
}

export interface Aad {
  userId: string;
  table: string;
  column: string;
  rowId: string;
}

const aadBytes = (a: Aad): Buffer =>
  Buffer.from(`${a.userId}|${a.table}|${a.column}|${a.rowId}`, "utf8");

export function newDataKey(): Buffer {
  return randomBytes(32);
}

export function encrypt(
  dek: Buffer,
  plaintext: Uint8Array | string,
  aad: Aad,
  keyVersion = 1,
): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", dek, iv);
  cipher.setAAD(aadBytes(aad));
  const data = Buffer.concat([
    cipher.update(
      typeof plaintext === "string"
        ? Buffer.from(plaintext, "utf8")
        : plaintext,
    ),
    cipher.final(),
  ]);
  return Buffer.concat([
    Buffer.from([FORMAT, keyVersion]),
    iv,
    cipher.getAuthTag(),
    data,
  ]);
}

export class DecryptError extends Error {
  constructor(reason: string) {
    // Never include the ciphertext or plaintext.
    super(`Could not decrypt: ${reason}`);
    this.name = "DecryptError";
  }
}

export function decrypt(dek: Buffer, blob: Uint8Array, aad: Aad): Buffer {
  const buf = Buffer.from(blob);
  if (buf.length < 30 || buf[0] !== FORMAT)
    throw new DecryptError("unknown format");
  const decipher = createDecipheriv("aes-256-gcm", dek, buf.subarray(2, 14));
  decipher.setAAD(aadBytes(aad));
  decipher.setAuthTag(buf.subarray(14, 30));
  try {
    return Buffer.concat([decipher.update(buf.subarray(30)), decipher.final()]);
  } catch {
    throw new DecryptError(
      "authentication failed (wrong key, row or tampered data)",
    );
  }
}

export const decryptText = (dek: Buffer, blob: Uint8Array, aad: Aad): string =>
  decrypt(dek, blob, aad).toString("utf8");

/** Wraps DEKs with a local AES-256 key. For local development, tests and seeding only. */
export class LocalKeyWrapper implements KeyWrapper {
  readonly keyVersion = 1;
  constructor(private readonly kek: Buffer) {
    if (kek.length !== 32)
      throw new Error("LOCAL_KEK_BASE64 must decode to 32 bytes");
  }
  async wrap(dek: Buffer): Promise<Buffer> {
    return encrypt(
      this.kek,
      dek,
      { userId: "-", table: "user_key", column: "wrapped_dek", rowId: "-" },
      this.keyVersion,
    );
  }
  async unwrap(wrapped: Buffer, keyVersion: number): Promise<Buffer> {
    if (keyVersion !== this.keyVersion)
      throw new DecryptError(`unknown KEK version ${keyVersion}`);
    return decrypt(this.kek, wrapped, {
      userId: "-",
      table: "user_key",
      column: "wrapped_dek",
      rowId: "-",
    });
  }
}
