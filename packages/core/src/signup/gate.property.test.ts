/**
 * Feature: 01-foundation, Property 7: The signup gate decides admission by the counting rule
 *
 * **Validates: Requirements 3.2, 3.3, 3.4, 3.11**
 *
 * The pure part of Property 7 is checked here against an independent model of the counting
 * rule. The other half of the property (a new user always gets a Data_Key and a `Personal`
 * workspace, 3.11) needs the Auth.js adapter and the database, so it is checked against
 * the adapter in task 14.2.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  countsTowardCap,
  decideAdmission,
  decideFirstSignIn,
  type GateConfig,
  type SignupSource,
} from "./index.ts";

const RUNS = { numRuns: 200 };

// ---- generators -------------------------------------------------------------------------

const alnum = fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789".split(""));
/** A canonical (trimmed, lower-case, ASCII) email. */
const canonicalEmail = fc
  .tuple(
    fc.string({ unit: alnum, minLength: 1, maxLength: 8 }),
    fc.constantFrom("x.io", "inkwise.io", "mail.in"),
  )
  .map(([local, domain]) => `${local}@${domain}`);

const ws = fc.string({ unit: fc.constantFrom(" ", "\t", "\n", "\r"), maxLength: 3 });

/** The same email as typed: random letter case and surrounding whitespace. */
const variantOf = (email: string) =>
  fc
    .tuple(ws, fc.array(fc.boolean(), { minLength: email.length, maxLength: email.length }), ws)
    .map(
      ([before, upper, after]) =>
        before + [...email].map((ch, i) => (upper[i] ? ch.toUpperCase() : ch)).join("") + after,
    );

interface ModelUser {
  waitlisted: boolean;
  seeded: boolean;
  signupSource: SignupSource;
}

/** An existing user row. Allowlisted users are never waitlisted. */
const existingUser: fc.Arbitrary<ModelUser> = fc.oneof(
  fc.record({
    waitlisted: fc.boolean(),
    seeded: fc.boolean(),
    signupSource: fc.constant<SignupSource>("open"),
  }),
  fc.record({
    waitlisted: fc.constant(false),
    seeded: fc.boolean(),
    signupSource: fc.constant<SignupSource>("allowlist"),
  }),
);

const population = fc.array(existingUser, { maxLength: 40 });
const cap = fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 45 }));

/** A new user's email, an allowlist that may or may not hold it, and how it is typed. */
const scenario = canonicalEmail.chain((email) =>
  fc.record({
    email: fc.constant(email),
    typed: variantOf(email),
    onAllowlist: fc.boolean(),
    others: fc.uniqueArray(canonicalEmail, { maxLength: 5 }),
  }),
);

// ---- the independent model ----------------------------------------------------------------

/** Users that use up a place: admitted, not seeded, not admitted through the allowlist. */
function modelCounted(users: readonly ModelUser[]): number {
  let n = 0;
  for (const u of users) {
    const admitted = u.waitlisted === false;
    const viaAllowlist = u.signupSource === "allowlist";
    if (admitted && !u.seeded && !viaAllowlist) n += 1;
  }
  return n;
}

function configFor(c: number, s: { email: string; onAllowlist: boolean; others: string[] }) {
  const list = s.others.filter((e) => e !== s.email);
  if (s.onAllowlist) list.push(s.email);
  const cfg: GateConfig = { cap: c, allowlist: new Set(list) };
  return cfg;
}

// ---- properties -----------------------------------------------------------------------------

describe("Property 7: the signup gate decides admission by the counting rule", () => {
  it("countsTowardCap agrees with the model: seeded and allowlisted users never count", () => {
    fc.assert(
      fc.property(population, (users) => {
        expect(users.filter(countsTowardCap).length).toBe(modelCounted(users));
        for (const u of users) {
          if (u.seeded || u.signupSource === "allowlist" || u.waitlisted) {
            expect(countsTowardCap(u)).toBe(false);
          }
        }
      }),
      RUNS,
    );
  });

  it("decideFirstSignIn admits exactly when allowlisted or the counted total is below the cap", () => {
    fc.assert(
      fc.property(population, cap, scenario, (users, c, s) => {
        const cfg = configFor(c, s);
        const counted = users.filter(countsTowardCap).length;
        const decision = decideFirstSignIn({ email: s.typed, countedAdmitted: counted, waitingCount: 0 }, cfg);

        const expectAdmitted = s.onAllowlist || modelCounted(users) < c;
        expect(decision.waitlisted).toBe(!expectAdmitted);
        expect(decision.source).toBe(s.onAllowlist ? "allowlist" : "open");
      }),
      RUNS,
    );
  });

  it("adding seeded or allowlisted users never changes the decision", () => {
    const uncounted = fc.array(
      fc.oneof(
        fc.record({
          waitlisted: fc.boolean(),
          seeded: fc.constant(true),
          signupSource: fc.constantFrom<SignupSource>("open", "allowlist"),
        }),
        fc.record({
          waitlisted: fc.constant(false),
          seeded: fc.boolean(),
          signupSource: fc.constant<SignupSource>("allowlist"),
        }),
      ),
      { minLength: 1, maxLength: 20 },
    );
    fc.assert(
      fc.property(population, uncounted, cap, scenario, (users, extra, c, s) => {
        const cfg = configFor(c, s);
        const before = decideFirstSignIn(
          { email: s.typed, countedAdmitted: users.filter(countsTowardCap).length, waitingCount: 0 },
          cfg,
        );
        const after = decideFirstSignIn(
          { email: s.typed, countedAdmitted: [...users, ...extra].filter(countsTowardCap).length, waitingCount: 0 },
          cfg,
        );
        expect(after).toEqual(before);
      }),
      RUNS,
    );
  });

  it("the decision is independent of email case and surrounding whitespace", () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 50 }),
        cap,
        scenario.chain((s) => fc.tuple(fc.constant(s), variantOf(s.email))),
        (counted, c, [s, otherTyping]) => {
          const cfg = configFor(c, s);
          const a = decideFirstSignIn({ email: s.typed, countedAdmitted: counted, waitingCount: 0 }, cfg);
          const b = decideFirstSignIn({ email: otherTyping, countedAdmitted: counted, waitingCount: 0 }, cfg);
          const canonical = decideFirstSignIn({ email: s.email, countedAdmitted: counted, waitingCount: 0 }, cfg);
          expect(a).toEqual(canonical);
          expect(b).toEqual(canonical);

          for (const position of [1, 2, 5]) {
            const input = { position, countedAdmitted: counted };
            expect(decideAdmission({ ...input, email: s.typed }, cfg)).toBe(
              decideAdmission({ ...input, email: s.email }, cfg),
            );
          }
        },
      ),
      RUNS,
    );
  });

  it("decideAdmission is consistent with join order", () => {
    fc.assert(
      fc.property(
        population,
        cap,
        fc.uniqueArray(canonicalEmail, { maxLength: 15 }),
        fc.uniqueArray(canonicalEmail, { maxLength: 5 }),
        (users, c, waitlist, allowlisted) => {
          const cfg: GateConfig = { cap: c, allowlist: new Set(allowlisted) };
          const counted = users.filter(countsTowardCap).length;
          const free = Math.max(0, c - modelCounted(users));

          // Waitlisted users that are not allowlisted, in join order, ranked from 1.
          const queue = waitlist.filter((e) => !cfg.allowlist.has(e));
          const admitted = queue.map((email, i) =>
            decideAdmission({ email, position: i + 1, countedAdmitted: counted }, cfg),
          );

          // Exactly the first `free` waitlisters are admitted: a prefix, never past the cap.
          expect(admitted).toEqual(queue.map((_, i) => i < free));
          const firstRefused = admitted.indexOf(false);
          if (firstRefused !== -1) {
            expect(admitted.slice(firstRefused).every((x) => !x)).toBe(true);
          }
          expect(counted + admitted.filter(Boolean).length).toBeLessThanOrEqual(
            Math.max(c, counted),
          );

          // Allowlisted emails are admitted at any position.
          for (const email of allowlisted) {
            expect(
              decideAdmission({ email, position: queue.length + 1, countedAdmitted: counted }, cfg),
            ).toBe(true);
          }

          // A first sign-in with nobody waiting decides as the first in the queue would.
          const fresh = "new.person@x.io";
          if (!cfg.allowlist.has(fresh)) {
            expect(decideFirstSignIn({ email: fresh, countedAdmitted: counted, waitingCount: 0 }, cfg).waitlisted).toBe(
              !decideAdmission({ email: fresh, position: 1, countedAdmitted: counted }, cfg),
            );
          }
        },
      ),
      RUNS,
    );
  });
});
