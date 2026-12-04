import { describe, expect, it } from "vitest";
import {
  countsTowardCap,
  decideAdmission,
  decideFirstSignIn,
  type GateConfig,
} from "./index.ts";

const cfg = (cap: number, allowlist: string[] = []): GateConfig => ({
  cap,
  allowlist: new Set(allowlist),
});

describe("decideFirstSignIn", () => {
  it("admits when the counted total is below the cap (3.2)", () => {
    expect(
      decideFirstSignIn(
        { email: "a@x.io", countedAdmitted: 2, waitingCount: 0 },
        cfg(3),
      ),
    ).toEqual({ waitlisted: false, source: "open" });
  });

  it("waitlists when the counted total equals the cap (3.3)", () => {
    expect(
      decideFirstSignIn(
        { email: "a@x.io", countedAdmitted: 3, waitingCount: 0 },
        cfg(3),
      ),
    ).toEqual({ waitlisted: true, source: "open" });
  });

  it("waitlists when the counted total is above the cap (3.3)", () => {
    expect(
      decideFirstSignIn(
        { email: "a@x.io", countedAdmitted: 5, waitingCount: 0 },
        cfg(3),
      ),
    ).toEqual({ waitlisted: true, source: "open" });
  });

  it("waitlists a newcomer when the free places belong to earlier waitlisters (3.7)", () => {
    // Cap raised from 0 to 1 while one person waits: the place is theirs.
    expect(
      decideFirstSignIn(
        { email: "late@x.io", countedAdmitted: 0, waitingCount: 1 },
        cfg(1),
      ),
    ).toEqual({ waitlisted: true, source: "open" });
    // One place more than the waitlist needs: the newcomer gets it.
    expect(
      decideFirstSignIn(
        { email: "late@x.io", countedAdmitted: 0, waitingCount: 1 },
        cfg(2),
      ),
    ).toEqual({ waitlisted: false, source: "open" });
  });

  it("rejects a negative or fractional waiting count", () => {
    expect(() =>
      decideFirstSignIn(
        { email: "a@x.io", countedAdmitted: 0, waitingCount: -1 },
        cfg(3),
      ),
    ).toThrow(RangeError);
    expect(() =>
      decideFirstSignIn(
        { email: "a@x.io", countedAdmitted: 0, waitingCount: 0.5 },
        cfg(3),
      ),
    ).toThrow(RangeError);
  });

  it("waitlists everyone not allowlisted when the cap is 0", () => {
    expect(
      decideFirstSignIn(
        { email: "a@x.io", countedAdmitted: 0, waitingCount: 0 },
        cfg(0),
      ),
    ).toEqual({ waitlisted: true, source: "open" });
  });

  it("admits an allowlisted email at the cap with source allowlist (3.4)", () => {
    expect(
      decideFirstSignIn(
        { email: "judge@x.io", countedAdmitted: 3, waitingCount: 0 },
        cfg(3, ["judge@x.io"]),
      ),
    ).toEqual({ waitlisted: false, source: "allowlist" });
  });

  it("marks an allowlisted email as allowlist even under the cap", () => {
    expect(
      decideFirstSignIn(
        { email: "judge@x.io", countedAdmitted: 0, waitingCount: 0 },
        cfg(3, ["judge@x.io"]),
      ),
    ).toEqual({ waitlisted: false, source: "allowlist" });
  });

  it("matches the allowlist case-insensitively and ignores surrounding spaces", () => {
    expect(
      decideFirstSignIn(
        { email: "  Judge@X.IO ", countedAdmitted: 3, waitingCount: 0 },
        cfg(3, ["judge@x.io"]),
      ),
    ).toEqual({ waitlisted: false, source: "allowlist" });
  });
});

describe("countsTowardCap (the counting rule)", () => {
  it("counts an admitted, non-seeded, open signup", () => {
    expect(
      countsTowardCap({
        waitlisted: false,
        seeded: false,
        signupSource: "open",
      }),
    ).toBe(true);
  });

  it("does not count allowlisted users, so judges never use up a place", () => {
    expect(
      countsTowardCap({
        waitlisted: false,
        seeded: false,
        signupSource: "allowlist",
      }),
    ).toBe(false);
  });

  it("does not count seeded or waitlisted users", () => {
    expect(
      countsTowardCap({
        waitlisted: false,
        seeded: true,
        signupSource: "open",
      }),
    ).toBe(false);
    expect(
      countsTowardCap({
        waitlisted: true,
        seeded: false,
        signupSource: "open",
      }),
    ).toBe(false);
  });

  it("leaves the open place for the next person after an allowlisted judge signs in at cap - 1", () => {
    const config = cfg(3, ["judge@x.io"]);
    const users: Array<Parameters<typeof countsTowardCap>[0]> = [
      { waitlisted: false, seeded: false, signupSource: "open" },
      { waitlisted: false, seeded: false, signupSource: "open" },
    ];
    const judge = decideFirstSignIn(
      {
        email: "judge@x.io",
        countedAdmitted: users.filter(countsTowardCap).length,
        waitingCount: 0,
      },
      config,
    );
    users.push({
      waitlisted: judge.waitlisted,
      seeded: false,
      signupSource: judge.source,
    });
    expect(
      decideFirstSignIn(
        {
          email: "next@x.io",
          countedAdmitted: users.filter(countsTowardCap).length,
          waitingCount: 0,
        },
        config,
      ),
    ).toEqual({ waitlisted: false, source: "open" });
  });
});

describe("decideAdmission (a waitlisted user's later request)", () => {
  it("keeps waitlisting while the cap is full", () => {
    expect(
      decideAdmission(
        { email: "w@x.io", position: 1, countedAdmitted: 3 },
        cfg(3),
      ),
    ).toBe(false);
  });

  it("admits waitlisters in join order when the cap is raised (3.7)", () => {
    // Cap raised from 3 to 5 with 3 counted admitted and 3 waiting: positions 1 and 2 get in.
    const raised = cfg(5);
    const admitted = [1, 2, 3].map((position) =>
      decideAdmission(
        { email: `w${position}@x.io`, position, countedAdmitted: 3 },
        raised,
      ),
    );
    expect(admitted).toEqual([true, true, false]);
  });

  it("does not admit a later joiner ahead of an earlier one who is still waiting", () => {
    // Position 2 asks first, while there is one place: 3 + 2 > 4, so it waits for position 1.
    expect(
      decideAdmission(
        { email: "w2@x.io", position: 2, countedAdmitted: 3 },
        cfg(4),
      ),
    ).toBe(false);
    expect(
      decideAdmission(
        { email: "w1@x.io", position: 1, countedAdmitted: 3 },
        cfg(4),
      ),
    ).toBe(true);
    // Once position 1 is admitted, the old position 2 becomes position 1 with 4 counted.
    expect(
      decideAdmission(
        { email: "w2@x.io", position: 1, countedAdmitted: 4 },
        cfg(4),
      ),
    ).toBe(false);
  });

  it("admits nobody when the cap is lowered below the admitted count, and has no way to un-admit", () => {
    // 5 counted admitted, cap lowered to 2: the 5 stay admitted (no decision touches them),
    // and no waitlister gets in.
    expect(
      decideAdmission(
        { email: "w1@x.io", position: 1, countedAdmitted: 5 },
        cfg(2),
      ),
    ).toBe(false);
  });

  it("admits a waitlister whose email is added to the allowlist, whatever the count (3.8)", () => {
    expect(
      decideAdmission(
        { email: "Late@X.io", position: 7, countedAdmitted: 9 },
        cfg(2, ["late@x.io"]),
      ),
    ).toBe(true);
  });

  it.each([0, -1, 1.5, Number.NaN])(
    "rejects position %j (positions start at 1)",
    (position) => {
      expect(() =>
        decideAdmission(
          { email: "w@x.io", position, countedAdmitted: 0 },
          cfg(3),
        ),
      ).toThrow(RangeError);
    },
  );
});
