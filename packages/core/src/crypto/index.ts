import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
} from "node:crypto";

/**
 * Envelope encryption for user text at rest (tech.md "Encryption").
 * Each user has a 256-bit data key (DEK). The DEK is stored only wrapped by a key
 * encryption key (KEK): Cloud KMS when deployed (`KmsKeyWrapper` in ./kms.ts), a local
 * key in development. Ciphertext layout: [version 1][key version 1][iv 12][tag 16][data].
 * The AAD binds a ciphertext to its user, table, column and row, so it can't be moved.
 */
const FORMAT = 1;

/** Who a data key belongs to. The wrapped key is bound to this user (AAD `user_key|<userId>`). */
export interface KeyOwner {
  userId: string;
}

export interface WrappedKey {
  wrapped: Buffer;
  /** The KEK version that wrapped it; stored in `user_key.kek_version`. */
  keyVersion: number;
}

export interface KeyWrapper {
  wrap(dek: Buffer, owner: KeyOwner): Promise<WrappedKey>;
  unwrap(wrapped: Buffer, keyVersion: number, owner: KeyOwner): Promise<Buffer>;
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
  return seal(dek, plaintext, aadBytes(aad), keyVersion);
}

/** AES-256-GCM with raw AAD bytes, in the ciphertext layout above. */
function seal(
  key: Buffer,
  plaintext: Uint8Array | string,
  aad: Buffer,
  keyVersion: number,
): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad);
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
  return unseal(dek, blob, aadBytes(aad));
}

function unseal(key: Buffer, blob: Uint8Array, aad: Buffer): Buffer {
  const buf = Buffer.from(blob);
  if (buf.length < 30 || buf[0] !== FORMAT)
    throw new DecryptError("unknown format");
  const decipher = createDecipheriv("aes-256-gcm", key, buf.subarray(2, 14));
  decipher.setAAD(aad);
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

const QUOTE_HASH_INFO = "inkwise quote hash v1";

/**
 * The Suggestion contract's `quote_hash` (design §2): HMAC-SHA256(k_q, quote) with
 * k_q = HKDF-SHA256(dek, salt = empty, info = "inkwise quote hash v1"), as 64 lowercase hex.
 * Keyed per user, so a short quote ("then") can't be recovered by guessing.
 */
export function quoteHash(dek: Buffer, quote: string): string {
  if (dek.length !== 32) throw new Error("quoteHash needs a 32 bytes data key");
  const kq = Buffer.from(
    hkdfSync("sha256", dek, Buffer.alloc(0), QUOTE_HASH_INFO, 32),
  );
  try {
    return createHmac("sha256", kq).update(quote, "utf8").digest("hex");
  } finally {
    kq.fill(0);
  }
}

/** Wraps DEKs with a local AES-256 key. For local development, tests and seeding only. */
export class LocalKeyWrapper implements KeyWrapper {
  static readonly KEY_VERSION = 1;
  constructor(private readonly kek: Buffer) {
    if (kek.length !== 32)
      throw new Error("LOCAL_KEK_BASE64 must decode to 32 bytes");
  }
  /** The same AAD as KmsKeyWrapper (design §2), so both bind a wrapped key to its user alike. */
  private static aad(owner: KeyOwner): Buffer {
    return Buffer.from(`user_key|${owner.userId}`, "utf8");
  }
  async wrap(dek: Buffer, owner: KeyOwner): Promise<WrappedKey> {
    const keyVersion = LocalKeyWrapper.KEY_VERSION;
    return {
      wrapped: seal(this.kek, dek, LocalKeyWrapper.aad(owner), keyVersion),
      keyVersion,
    };
  }
  async unwrap(
    wrapped: Buffer,
    keyVersion: number,
    owner: KeyOwner,
  ): Promise<Buffer> {
    if (keyVersion !== LocalKeyWrapper.KEY_VERSION)
      throw new DecryptError(`unknown KEK version ${keyVersion}`);
    return unseal(this.kek, wrapped, LocalKeyWrapper.aad(owner));
  }
}

export { KeysUnavailableError, KmsKeyWrapper, type KmsClient } from "./kms.ts";
export {
  assertKeyWrapperAllowed,
  selectKeyWrapper,
  type KeyWrapperEnv,
} from "./select.ts";
