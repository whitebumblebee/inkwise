import type { KeyWrapper } from "@inkwise/core/crypto";

export interface StoredKey {
  wrapped: Buffer;
  keyVersion: number;
}

/**
 * A user's data key for one request (Requirement 7.10). The key is unwrapped the first time
 * it is needed, at most once (concurrent callers share the same unwrap), held only in this
 * object, and zero-filled by `close()` when the request ends. One source serves one user.
 */
export class KeySource {
  private userId: string | undefined;
  private pending: Promise<Buffer> | undefined;
  private key: Buffer | undefined;
  private isClosed = false;

  constructor(private readonly wrapper: KeyWrapper) {}

  get closed(): boolean {
    return this.isClosed;
  }

  /** The user's data key. `load` reads the wrapped key; it runs at most once. */
  dataKey(userId: string, load: () => Promise<StoredKey | null>): Promise<Buffer> {
    if (this.isClosed) return Promise.reject(new Error("key source is closed"));
    if (this.userId !== undefined && this.userId !== userId)
      return Promise.reject(new Error("key source belongs to another user"));
    this.userId = userId;
    this.pending ??= (async () => {
      const stored = await load();
      if (!stored) throw new Error("no data key for this user");
      const key = await this.wrapper.unwrap(stored.wrapped, stored.keyVersion, { userId });
      if (this.isClosed) {
        key.fill(0);
        throw new Error("key source is closed");
      }
      this.key = key;
      return key;
    })();
    // A failed unwrap (e.g. KMS unavailable) may be retried later in the same request.
    this.pending.catch(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  /** Zero-fills the key. Call when the request's scope ends. */
  close(): void {
    this.isClosed = true;
    this.key?.fill(0);
    this.key = undefined;
    this.pending = undefined;
  }
}

/** Runs `fn` with a fresh KeySource and closes it afterwards, whether `fn` succeeds or not. */
export async function withKeySource<T>(
  wrapper: KeyWrapper,
  fn: (keys: KeySource) => Promise<T>,
): Promise<T> {
  const keys = new KeySource(wrapper);
  try {
    return await fn(keys);
  } finally {
    keys.close();
  }
}
