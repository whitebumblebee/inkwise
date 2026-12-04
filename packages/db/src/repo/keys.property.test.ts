import type { PGlite } from "@electric-sql/pglite";
import { LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import { uuidv7 } from "@inkwise/core/ids";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CountingWrapper,
  insertDocument,
  insertUser,
  type FixtureUser,
} from "../testing/fixtures.ts";
import { migratedPglite } from "../testing/pglite.ts";
import { withKeySource } from "./keys.ts";
import { createDb, type Database, type UserRepo } from "./scope.ts";

// Feature: 01-foundation, Property 10: A request unwraps the Data_Key at most once
// **Validates: Requirements 7.10**
//
// One request = one withKeySource. Inside it, any number of forUser scopes (run one after
// another or concurrently) share the KeySource, and each scope makes any mix of repository
// calls (one after another or concurrently). The counting fake KeyWrapper must record at
// most one unwrap, and every key it handed out must be zero-filled once the request ends,
// also when the request throws.

const PROPERTY = "Feature: 01-foundation, Property 10: A request unwraps the Data_Key at most once";

/** CountingWrapper that also keeps the DEK buffers it returned, to check zero-filling. */
class RecordingWrapper extends CountingWrapper {
  readonly issued: Buffer[] = [];
  override async unwrap(wrapped: Buffer, keyVersion: number, owner: { userId: string }) {
    const dek = await super.unwrap(wrapped, keyVersion, owner);
    this.issued.push(dek);
    return dek;
  }
}

type Op =
  | { kind: "list"; limit: number | undefined }
  | { kind: "listNext" }
  | { kind: "getOwn"; index: number }
  | { kind: "getOther" }
  | { kind: "getMissing" };

/** Whether the op decrypts a title (and so needs the data key). */
const needsKey = (op: Op) => op.kind === "list" || op.kind === "listNext" || op.kind === "getOwn";

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant("list" as const), limit: fc.option(fc.integer({ min: 1, max: 60 }), { nil: undefined }) }),
  fc.constant({ kind: "listNext" as const }),
  fc.record({ kind: fc.constant("getOwn" as const), index: fc.nat({ max: 2 }) }),
  fc.constant({ kind: "getOther" as const }),
  fc.constant({ kind: "getMissing" as const }),
);

const scopeArb = fc.record({
  ops: fc.array(opArb, { maxLength: 6 }),
  concurrent: fc.boolean(),
  /** Throw inside this scope after its ops (rolls the scope back and fails the request). */
  throws: fc.boolean(),
});

const requestArb = fc.record({
  scopes: fc.array(scopeArb, { minLength: 1, maxLength: 4 }),
  concurrent: fc.boolean(),
  /** Throw from the request itself after every scope ran. */
  throwsAtEnd: fc.boolean(),
});

class RequestFailed extends Error {}

let client: PGlite;
let database: Database;
let a: FixtureUser;
let aDocs: string[];
let bDoc: string;
const local = new LocalKeyWrapper(newDataKey());

beforeAll(async () => {
  const m = await migratedPglite();
  client = m.client;
  database = m.db as unknown as Database;
  a = await insertUser(client, local, "a@example.com");
  const b = await insertUser(client, local, "b@example.com");
  aDocs = [
    await insertDocument(client, a, "first", "2026-11-01T00:00:00Z"),
    await insertDocument(client, a, "second", "2026-11-02T00:00:00Z"),
    await insertDocument(client, a, "third", "2026-11-03T00:00:00Z"),
  ];
  bDoc = await insertDocument(client, b, "B's draft", "2026-11-02T00:00:00Z");
  await client.exec("set role inkwise_app");
}, 60_000);

afterAll(async () => {
  await client.close();
});

async function runOp(repo: UserRepo, op: Op): Promise<void> {
  switch (op.kind) {
    case "list":
      expect((await repo.documents.list({ limit: op.limit })).items.length).toBeGreaterThan(0);
      return;
    case "listNext": {
      const first = await repo.documents.list({ limit: 1 });
      const next = await repo.documents.list({ cursor: first.nextCursor, limit: 1 });
      expect(next.items[0]?.id).not.toBe(first.items[0]?.id);
      return;
    }
    case "getOwn":
      expect((await repo.documents.get(aDocs[op.index]!))?.id).toBe(aDocs[op.index]);
      return;
    case "getOther":
      expect(await repo.documents.get(bDoc)).toBeNull();
      return;
    case "getMissing":
      expect(await repo.documents.get(uuidv7())).toBeNull();
      return;
  }
}

describe(PROPERTY, () => {
  it("unwraps at most once per request and zero-fills the key when the request ends", async () => {
    await fc.assert(
      fc.asyncProperty(requestArb, async (plan) => {
        const wrapper = new RecordingWrapper(local);
        const db = createDb(database, { wrapper });
        const anyThrow = plan.throwsAtEnd || plan.scopes.some((s) => s.throws);

        const request = withKeySource(wrapper, async (keys) => {
          const scope = (s: (typeof plan.scopes)[number]) =>
            db.forUser(
              a.userId,
              async (repo) => {
                if (s.concurrent) await Promise.all(s.ops.map((op) => runOp(repo, op)));
                else for (const op of s.ops) await runOp(repo, op);
                if (s.throws) throw new RequestFailed("scope failed");
              },
              { keys },
            );
          if (plan.concurrent) {
            // allSettled so every scope finishes before the request ends, then fail like Promise.all.
            const results = await Promise.allSettled(plan.scopes.map(scope));
            const failed = results.find((r) => r.status === "rejected");
            if (failed) throw failed.reason;
          } else {
            for (const s of plan.scopes) await scope(s);
          }
          if (plan.throwsAtEnd) throw new RequestFailed("request failed");
        });

        if (anyThrow) await expect(request).rejects.toBeInstanceOf(RequestFailed);
        else await request;

        expect(wrapper.unwraps).toBeLessThanOrEqual(1);
        expect(wrapper.issued).toHaveLength(wrapper.unwraps);
        if (!anyThrow) {
          // Every op ran: the key was unwrapped exactly when some op decrypted a title.
          const wanted = plan.scopes.some((s) => s.ops.some(needsKey)) ? 1 : 0;
          expect(wrapper.unwraps).toBe(wanted);
        }
        for (const dek of wrapper.issued) expect(dek.every((byte) => byte === 0)).toBe(true);
      }),
      { numRuns: 100 },
    );
  }, 120_000);
});
