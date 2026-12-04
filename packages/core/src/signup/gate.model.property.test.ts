// Feature: 01-foundation, Property 8: The cap invariant holds and admission follows join order
//
// Model-based test (fast-check `fc.commands` + `fc.modelRun`). The real system is the pure
// gate functions plus a small in-memory user store that does what `repo/auth.ts` does under
// the advisory lock: count with `countsTowardCap`, rank waitlisters by join order, and call
// `decideFirstSignIn` / `decideAdmission`. Commands: sign-in (new or returning email, any
// letter case), a page request by one waitlister, an admit pass over every waitlister in a
// rotated order, raise cap, lower cap, allowlist add.
//
// Invariants checked after every command:
//   - Cap (3.10, read with the "lowering never un-admits" rule from design §4): let
//     `ceiling = max(cap, counted at the moment the cap was last changed)`. The counted
//     admitted users never exceed `ceiling`; once the count is at or below the cap it stays
//     there. With no cap change since the start this is exactly `counted <= cap`.
//   - Nobody admitted is ever un-admitted, and their signup source never changes.
//   - Join order (3.7): an admission through the open path never takes the place of an
//     earlier waitlister. Right after user v is admitted with source `open`, every user
//     still waiting who joined before v still fits (`counted + position <= cap`), so the
//     admitted waitlisters form a prefix of the waitlist. Only allowlisted users jump it.
//   - Allowlist (3.4, 3.8): an allowlisted email that signs in or makes a request is admitted
//     at once with source `allowlist`, and doing so never changes the counted total.
//   - Liveness (3.7, 3.8): when the earliest waitlister makes a request and the count is
//     below the cap, that user is admitted; after an admit pass nobody allowlisted is left
//     waiting and the first one left has no room.
//
// **Validates: Requirements 3.7, 3.8, 3.10**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  countsTowardCap,
  decideAdmission,
  decideFirstSignIn,
  normaliseEmail,
  type GateConfig,
  type SignupSource,
} from "./gate.ts";

interface StoredUser {
  email: string; // normalised
  joinSeq: number;
  waitlisted: boolean;
  seeded: boolean;
  signupSource: SignupSource;
}

/** In-memory stand-in for the `user` table plus the gate config. */
class InMemoryGate {
  readonly users = new Map<string, StoredUser>();
  private seq = 0;
  cfg: { cap: number; allowlist: Set<string> };

  constructor(cap: number) {
    this.cfg = { cap, allowlist: new Set() };
  }

  private gateConfig(): GateConfig {
    return { cap: this.cfg.cap, allowlist: this.cfg.allowlist };
  }

  counted(): number {
    let n = 0;
    for (const u of this.users.values()) if (countsTowardCap(u)) n++;
    return n;
  }

  /** Waitlisted users ordered by join order (`created_at, id`). */
  waitlist(): StoredUser[] {
    return [...this.users.values()]
      .filter((u) => u.waitlisted)
      .sort((a, b) => a.joinSeq - b.joinSeq);
  }

  /** First sign-in creates the user; a returning waitlister goes through admitIfRoom. */
  signIn(rawEmail: string): void {
    const email = normaliseEmail(rawEmail);
    const existing = this.users.get(email);
    if (existing) {
      if (existing.waitlisted) this.admitIfRoom(email);
      return;
    }
    const d = decideFirstSignIn(
      {
        email: rawEmail,
        countedAdmitted: this.counted(),
        waitingCount: this.waitlist().length,
      },
      this.gateConfig(),
    );
    this.users.set(email, {
      email,
      joinSeq: this.seq++,
      waitlisted: d.waitlisted,
      seeded: false,
      signupSource: d.source,
    });
  }

  /** What `resolveViewer` calls for a waitlisted user, under the same lock. */
  admitIfRoom(email: string): void {
    const user = this.users.get(email);
    if (!user || !user.waitlisted) return;
    const position = this.waitlist().findIndex((u) => u.email === email) + 1;
    const cfg = this.gateConfig();
    if (
      decideAdmission({ email, position, countedAdmitted: this.counted() }, cfg)
    ) {
      user.waitlisted = false;
      if (this.cfg.allowlist.has(email)) user.signupSource = "allowlist";
    }
  }
}

interface Model {
  cap: number;
  allowlist: Set<string>;
  /** max(cap, counted) captured at the last cap change. */
  ceiling: number;
}

type Snapshot = Map<string, SignupSource>;

function admittedSnapshot(real: InMemoryGate): Snapshot {
  const s: Snapshot = new Map();
  for (const u of real.users.values())
    if (!u.waitlisted) s.set(u.email, u.signupSource);
  return s;
}

function checkInvariants(m: Model, real: InMemoryGate, before: Snapshot): void {
  const counted = real.counted();
  // Cap invariant.
  expect(counted).toBeLessThanOrEqual(m.ceiling);
  // Nobody admitted is un-admitted, and their source is unchanged.
  for (const [email, source] of before) {
    const u = real.users.get(email);
    expect(u?.waitlisted).toBe(false);
    expect(u?.signupSource).toBe(source);
  }
  // Join order: an open admission never takes the place of an earlier waitlister. Right
  // after user v is admitted through the open path, every user still waiting who joined
  // before v must still fit: counted + their position <= cap.
  const waiting = real.waitlist();
  for (const v of real.users.values()) {
    if (v.waitlisted || v.signupSource !== "open" || before.has(v.email))
      continue;
    waiting.forEach((w, i) => {
      if (w.joinSeq < v.joinSeq) {
        expect(
          counted + i + 1,
          `${v.email} took the place of ${w.email}, who joined earlier and is still waiting`,
        ).toBeLessThanOrEqual(m.cap);
      }
    });
  }
  // The store and the model agree on config.
  expect(real.cfg.cap).toBe(m.cap);
}

// A small pool so the same people come back often (returning sign-ins), and a small
// starting cap so the waitlist fills early.
const POOL = ["a@x.io", "b@x.io", "c@x.io", "d@x.io", "e@x.io", "f@x.io"];

const emailArb = fc
  .tuple(fc.constantFrom(...POOL), fc.constantFrom("lower", "upper", "padded"))
  .map(([e, style]) =>
    style === "upper" ? e.toUpperCase() : style === "padded" ? `  ${e} ` : e,
  );

type Cmd = fc.Command<Model, InMemoryGate>;

class SignIn implements Cmd {
  constructor(readonly email: string) {}
  check = () => true;
  run(m: Model, real: InMemoryGate): void {
    const before = admittedSnapshot(real);
    const countedBefore = real.counted();
    const key = normaliseEmail(this.email);
    const allowlisted = m.allowlist.has(key);
    real.signIn(this.email);
    const u = real.users.get(key);
    expect(u).toBeDefined();
    if (allowlisted && !before.has(key)) {
      expect(u?.waitlisted).toBe(false);
      expect(u?.signupSource).toBe("allowlist");
      expect(real.counted()).toBe(countedBefore);
    }
    checkInvariants(m, real, before);
  }
  toString = () => `SignIn(${JSON.stringify(this.email)})`;
}

class PageRequest implements Cmd {
  constructor(readonly pick: number) {}
  check = () => true;
  run(m: Model, real: InMemoryGate): void {
    const waiting = real.waitlist();
    const before = admittedSnapshot(real);
    if (waiting.length === 0) return checkInvariants(m, real, before);
    const index = this.pick % waiting.length;
    const user = waiting[index]!;
    const countedBefore = real.counted();
    real.admitIfRoom(user.email);
    if (m.allowlist.has(user.email)) {
      expect(user.waitlisted).toBe(false);
      expect(user.signupSource).toBe("allowlist");
      expect(real.counted()).toBe(countedBefore);
    } else if (index === 0 && countedBefore < m.cap) {
      expect(user.waitlisted, "earliest waitlister with room left").toBe(false);
    }
    checkInvariants(m, real, before);
  }
  toString = () => `PageRequest(${this.pick})`;
}

class AdmitPass implements Cmd {
  constructor(readonly rotate: number) {}
  check = () => true;
  run(m: Model, real: InMemoryGate): void {
    // Every waitlister makes a request, in a rotated order, until a full round admits
    // nobody (an allowlisted admission can move later waitlisters up the queue).
    for (let changed = true; changed; ) {
      changed = false;
      const waiting = real.waitlist();
      const n = waiting.length;
      for (let i = 0; i < n; i++) {
        const user = waiting[(i + this.rotate) % n]!;
        const before = admittedSnapshot(real);
        real.admitIfRoom(user.email);
        if (!user.waitlisted) changed = true;
        checkInvariants(m, real, before);
      }
    }
    // Liveness (3.7, 3.8): once nobody else gets in, nobody left waiting is allowlisted,
    // and the first one left really has no room.
    const left = real.waitlist();
    for (const u of left) expect(m.allowlist.has(u.email)).toBe(false);
    if (left.length > 0) expect(real.counted() + 1).toBeGreaterThan(m.cap);
  }
  toString = () => `AdmitPass(${this.rotate})`;
}

class SetCap implements Cmd {
  constructor(readonly delta: number) {}
  check = () => true;
  run(m: Model, real: InMemoryGate): void {
    const before = admittedSnapshot(real);
    const cap = Math.max(0, m.cap + this.delta);
    m.cap = cap;
    real.cfg.cap = cap;
    // Changing the cap admits and un-admits nobody by itself.
    m.ceiling = Math.max(cap, real.counted());
    expect(admittedSnapshot(real)).toEqual(before);
    checkInvariants(m, real, before);
  }
  toString = () =>
    `${this.delta >= 0 ? "RaiseCap" : "LowerCap"}(${Math.abs(this.delta)})`;
}

class AllowlistAdd implements Cmd {
  constructor(readonly email: string) {}
  check = () => true;
  run(m: Model, real: InMemoryGate): void {
    const before = admittedSnapshot(real);
    const key = normaliseEmail(this.email);
    m.allowlist.add(key);
    real.cfg.allowlist.add(key);
    // Adding to the allowlist admits nobody until that user's next request (3.8).
    expect(admittedSnapshot(real)).toEqual(before);
    checkInvariants(m, real, before);
  }
  toString = () => `AllowlistAdd(${JSON.stringify(this.email)})`;
}

const commandsArb = fc.commands(
  [
    emailArb.map((e) => new SignIn(e)),
    emailArb.map((e) => new SignIn(e)),
    fc.nat({ max: 7 }).map((p) => new PageRequest(p)),
    fc.nat({ max: 7 }).map((r) => new AdmitPass(r)),
    fc.integer({ min: 1, max: 3 }).map((d) => new SetCap(d)),
    fc.integer({ min: -3, max: -1 }).map((d) => new SetCap(d)),
    emailArb.map((e) => new AllowlistAdd(e)),
  ],
  { maxCommands: 40 },
);

describe("Property 8: The cap invariant holds and admission follows join order", () => {
  it("holds for every sequence of sign-ins, requests, cap changes and allowlist adds", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2 }), commandsArb, (cap, cmds) => {
        const real = new InMemoryGate(cap);
        const model: Model = { cap, allowlist: new Set(), ceiling: cap };
        fc.modelRun(() => ({ model, real }), cmds);
      }),
      { numRuns: 1000 },
    );
  });

  // Counterexamples found while writing this test, pinned so they run every time.
  it.each([
    {
      name: "a newcomer doesn't take a place freed for an earlier waitlister",
      cap: 0,
      cmds: [new SignIn("a@x.io"), new SetCap(1), new SignIn("d@x.io")],
    },
    {
      name: "a later waitlister doesn't get in ahead of an earlier one",
      cap: 0,
      cmds: [
        new SignIn("a@x.io"),
        new SignIn("b@x.io"),
        new SetCap(1),
        new PageRequest(1),
      ],
    },
    {
      name: "an allowlisted waitlister is admitted on the next request",
      cap: 0,
      cmds: [
        new SignIn("g@x.io"),
        new AllowlistAdd("g@x.io"),
        new AdmitPass(0),
      ],
    },
  ])("$name", ({ cap, cmds }) => {
    const real = new InMemoryGate(cap);
    const model: Model = { cap, allowlist: new Set(), ceiling: cap };
    fc.modelRun(() => ({ model, real }), cmds);
  });
});
