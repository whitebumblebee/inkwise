import type { KeyOwner, KeyWrapper, WrappedKey } from "./index.ts";

/**
 * Wraps per-user data keys with Cloud KMS (Requirement 7.6). The only file that imports
 * `@google-cloud/kms`, and only lazily, so local development and tests never load it.
 *
 * - wrap: encrypt with the CryptoKey name (KMS picks the primary version), AAD
 *   `user_key|<userId>`, CRC32C checks both ways, and the version parsed from the response
 *   `name` (`.../cryptoKeyVersions/<n>`), stored in `user_key.kek_version` (Requirement 7.8).
 * - unwrap: decrypt with the CryptoKey name; KMS finds the version from the ciphertext, so
 *   any version that is still enabled unwraps old rows after rotation.
 * - Network, 5xx and other transient failures become `KeysUnavailableError`
 *   (code `keys_unavailable`, HTTP 503 in the web app, Requirement 7.9).
 *
 * Docs checked: https://docs.cloud.google.com/kms/docs/encrypt-decrypt (Node.js sample)
 * and https://docs.cloud.google.com/kms/docs/data-integrity-guidelines.
 */

type Bytes = Uint8Array | string | null | undefined;
type Int64Value = { value?: unknown } | null | undefined;

export interface KmsEncryptRequest {
  name: string;
  plaintext: Uint8Array;
  plaintextCrc32c: { value: number };
  additionalAuthenticatedData: Uint8Array;
  additionalAuthenticatedDataCrc32c: { value: number };
}
export interface KmsEncryptResponse {
  name?: string | null;
  ciphertext?: Bytes;
  ciphertextCrc32c?: Int64Value;
  verifiedPlaintextCrc32c?: boolean | null;
  verifiedAdditionalAuthenticatedDataCrc32c?: boolean | null;
}
export interface KmsDecryptRequest {
  name: string;
  ciphertext: Uint8Array;
  ciphertextCrc32c: { value: number };
  additionalAuthenticatedData: Uint8Array;
  additionalAuthenticatedDataCrc32c: { value: number };
}
export interface KmsDecryptResponse {
  plaintext?: Bytes;
  plaintextCrc32c?: Int64Value;
}

/** The part of `KeyManagementServiceClient` this wrapper uses. Tests pass a fake. */
export interface KmsClient {
  encrypt(request: KmsEncryptRequest): Promise<readonly [KmsEncryptResponse, ...unknown[]]>;
  decrypt(request: KmsDecryptRequest): Promise<readonly [KmsDecryptResponse, ...unknown[]]>;
}

export type KeysUnavailableReason = "unavailable" | "integrity";

/** Cloud KMS could not be reached or returned data that failed its checks. Carries no key material. */
export class KeysUnavailableError extends Error {
  readonly code = "keys_unavailable";
  constructor(
    readonly reason: KeysUnavailableReason,
    readonly op: "wrap" | "unwrap",
    readonly grpcCode?: number,
  ) {
    super(`Cloud KMS ${op} failed: ${reason}${grpcCode === undefined ? "" : ` (code ${grpcCode})`}`);
    this.name = "KeysUnavailableError";
  }
}

// CRC32C (Castagnoli, reflected polynomial 0x82F63B78), as Cloud KMS uses for checksums.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32c(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const CRYPTO_KEY = /^projects\/[^/]+\/locations\/[^/]+\/keyRings\/[^/]+\/cryptoKeys\/[^/]+$/;

// gRPC: UNKNOWN 2, DEADLINE_EXCEEDED 4, RESOURCE_EXHAUSTED 8, ABORTED 10, INTERNAL 13, UNAVAILABLE 14.
const TRANSIENT_GRPC = new Set([2, 4, 8, 10, 13, 14]);
const NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "EPIPE",
  "ENETUNREACH",
  "EHOSTUNREACH",
]);

function transientCode(e: unknown): { transient: boolean; grpcCode?: number } {
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === "number") {
    if (TRANSIENT_GRPC.has(code)) return { transient: true, grpcCode: code };
    if (code >= 500 && code <= 599) return { transient: true };
  }
  if (typeof code === "string" && NETWORK_CODES.has(code)) return { transient: true };
  return { transient: false };
}

const toBuffer = (b: Bytes): Buffer =>
  typeof b === "string" ? Buffer.from(b, "base64") : Buffer.from(b ?? new Uint8Array(0));

const int64 = (v: Int64Value): number | undefined =>
  v?.value === undefined || v.value === null ? undefined : Number(String(v.value));

export class KmsKeyWrapper implements KeyWrapper {
  private client: KmsClient | undefined;

  /** `keyName` is a CryptoKey resource name (not a version); `client` defaults to the real SDK. */
  constructor(
    private readonly keyName: string,
    client?: KmsClient,
  ) {
    if (!CRYPTO_KEY.test(keyName))
      throw new Error(
        "KMS_KEY_NAME must be a CryptoKey name: projects/<p>/locations/<l>/keyRings/<r>/cryptoKeys/<k>",
      );
    this.client = client;
  }

  private async kms(): Promise<KmsClient> {
    if (!this.client) {
      const { KeyManagementServiceClient } = await import("@google-cloud/kms");
      this.client = new KeyManagementServiceClient();
    }
    return this.client;
  }

  private static aad(owner: KeyOwner): Buffer {
    return Buffer.from(`user_key|${owner.userId}`, "utf8");
  }

  private async call<T>(op: "wrap" | "unwrap", fn: (kms: KmsClient) => Promise<T>): Promise<T> {
    const kms = await this.kms();
    try {
      return await fn(kms);
    } catch (e) {
      const { transient, grpcCode } = transientCode(e);
      // A new error without `cause`: the original message may echo request bytes.
      if (transient) throw new KeysUnavailableError("unavailable", op, grpcCode);
      throw e;
    }
  }

  async wrap(dek: Buffer, owner: KeyOwner): Promise<WrappedKey> {
    const aad = KmsKeyWrapper.aad(owner);
    const [res] = await this.call("wrap", (kms) =>
      kms.encrypt({
        name: this.keyName,
        plaintext: dek,
        plaintextCrc32c: { value: crc32c(dek) },
        additionalAuthenticatedData: aad,
        additionalAuthenticatedDataCrc32c: { value: crc32c(aad) },
      }),
    );
    const wrapped = toBuffer(res.ciphertext);
    const version = res.name?.startsWith(`${this.keyName}/cryptoKeyVersions/`)
      ? /\/cryptoKeyVersions\/(\d+)$/.exec(res.name)?.[1]
      : undefined;
    if (
      !res.verifiedPlaintextCrc32c ||
      !res.verifiedAdditionalAuthenticatedDataCrc32c ||
      wrapped.length === 0 ||
      int64(res.ciphertextCrc32c) !== crc32c(wrapped) ||
      version === undefined
    )
      throw new KeysUnavailableError("integrity", "wrap");
    return { wrapped, keyVersion: Number(version) };
  }

  /** `keyVersion` is informational: KMS reads the version from the ciphertext itself. */
  async unwrap(wrapped: Buffer, _keyVersion: number, owner: KeyOwner): Promise<Buffer> {
    const aad = KmsKeyWrapper.aad(owner);
    const [res] = await this.call("unwrap", (kms) =>
      kms.decrypt({
        name: this.keyName,
        ciphertext: wrapped,
        ciphertextCrc32c: { value: crc32c(wrapped) },
        additionalAuthenticatedData: aad,
        additionalAuthenticatedDataCrc32c: { value: crc32c(aad) },
      }),
    );
    const dek = toBuffer(res.plaintext);
    if (int64(res.plaintextCrc32c) !== crc32c(dek)) {
      dek.fill(0);
      throw new KeysUnavailableError("integrity", "unwrap");
    }
    return dek;
  }
}
