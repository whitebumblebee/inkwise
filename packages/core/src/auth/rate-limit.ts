/**
 * Magic-link rate limit (design §3 adapter `createVerificationToken`; Requirement 1.14).
 * Tokens live 15 minutes, so the unexpired tokens for an email are exactly those issued in
 * the last 15 minutes and not yet used. At most 5 may exist at once.
 */

export const MAGIC_LINK_TTL_SECONDS = 15 * 60;
export const MAGIC_LINK_MAX_UNEXPIRED = 5;

/**
 * `previousUnexpired` holds the `expires` times of the email's verification tokens.
 * Any already expired at `now` (expires <= now) are ignored, so a stale read can't
 * over-count. A send is allowed only while fewer than 5 remain.
 */
export function allowedToSend(previousUnexpired: readonly Date[], now: Date): boolean {
  const t = now.getTime();
  let live = 0;
  for (const expires of previousUnexpired) {
    if (expires.getTime() > t) live += 1;
  }
  return live < MAGIC_LINK_MAX_UNEXPIRED;
}
