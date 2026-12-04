/**
 * Signup gate decisions (design §4, Requirement 3). Pure: every input is explicit, so the
 * repository in `@inkwise/db` supplies the counts and position under the advisory lock.
 */

export type SignupSource = "open" | "allowlist";

export interface GateConfig {
  cap: number;
  /** Lower-cased, trimmed emails. */
  allowlist: ReadonlySet<string>;
}

export type FirstSignInDecision =
  | { waitlisted: false; source: "allowlist" | "open" }
  | { waitlisted: true; source: "open" };

/** Normalises an email for allowlist comparison: trimmed and lower-cased. */
export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isAllowlisted(email: string, cfg: GateConfig): boolean {
  return cfg.allowlist.has(normaliseEmail(email));
}

/**
 * The counting rule: a user uses up a place only if admitted, not seeded and not admitted
 * through the allowlist. `countedAdmitted` in the functions below is the number of users
 * for which this is true (in SQL: `waitlisted = false and seeded = false and
 * signup_source <> 'allowlist'`).
 */
export function countsTowardCap(user: {
  waitlisted: boolean;
  seeded: boolean;
  signupSource: SignupSource;
}): boolean {
  return !user.waitlisted && !user.seeded && user.signupSource !== "allowlist";
}

/**
 * Decides a first sign-in (3.2, 3.3, 3.4, 3.7). `waitingCount` is the number of users
 * already on the waitlist. A newcomer would join at position `waitingCount + 1`, so it is
 * admitted only when `countedAdmitted + waitingCount < cap`: a place freed by raising the
 * cap goes to the earliest waitlister, never to someone who signs up later. With nobody
 * waiting this is the plain "below the cap" rule of 3.2.
 */
export function decideFirstSignIn(
  input: { email: string; countedAdmitted: number; waitingCount: number },
  cfg: GateConfig,
): FirstSignInDecision {
  if (isAllowlisted(input.email, cfg)) {
    return { waitlisted: false, source: "allowlist" };
  }
  const waiting = input.waitingCount;
  if (!Number.isInteger(waiting) || waiting < 0) {
    throw new RangeError("waiting count must be a non-negative integer");
  }
  if (input.countedAdmitted + waiting < cfg.cap) {
    return { waitlisted: false, source: "open" };
  }
  return { waitlisted: true, source: "open" };
}

/**
 * Decides whether a waitlisted user is admitted on a later request (3.7, 3.8).
 * `position` is the user's rank among waitlisted users ordered by `(created_at, id)`,
 * starting at 1. Admitting only when `countedAdmitted + position <= cap` means nobody gets
 * in ahead of an earlier joiner who is still waiting, and the cap holds. Lowering the cap
 * admits nobody; no decision here ever un-admits a user.
 */
export function decideAdmission(
  input: { email: string; position: number; countedAdmitted: number },
  cfg: GateConfig,
): boolean {
  if (!Number.isInteger(input.position) || input.position < 1) {
    throw new RangeError("waitlist position must be an integer starting at 1");
  }
  if (isAllowlisted(input.email, cfg)) return true;
  return input.countedAdmitted + input.position <= cfg.cap;
}
