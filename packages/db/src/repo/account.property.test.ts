import { LocalKeyWrapper, newDataKey } from "@inkwise/core/crypto";
import { getTableConfig } from "drizzle-orm/pg-core";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { userDataTables } from "../schema/registry.ts";
import { testPg, type TestPg } from "../testing/pg.ts";
import {
  prng,
  q,
  rowFactory,
  userTableModels,
  type Owner,
} from "../testing/rows.ts";
import { createDb, type Db } from "./scope.ts";

// Feature: 01-foundation, Property 4: Deleting an account removes all of its rows and none of another's
// **Validates: Requirements 4.4, 4.5, 4.7**
//
// Runs on PGlite by default, or on a throwaway database on DATABASE_URL_TEST. Setup and every
// check run as the owner (a superuser, so RLS does not hide anything from the checks); the
// deletion itself runs as `inkwise_app` (SET ROLE), so RLS applies to the code under test.

const PROPERTY =
  "Feature: 01-foundation, Property 4: Deleting an account removes all of its rows and none of another's";
const USAGE_EVENT = "usage_event";

/** Every User_Data_Table, enumerated from the schema: a new table is covered automatically. */
const models = userTableModels();

let t: TestPg;
let db: Db;
const wrapper = new LocalKeyWrapper(newDataKey());
const factory = rowFactory(
  () => t,
  wrapper,
  () => models,
);

beforeAll(async () => {
  t = await testPg();
  db = createDb(t.db, { wrapper });
}, 120_000);

afterAll(async () => {
  await t?.close();
});

/** Rows with a null user_id in every nullable User_Data_Table, keyed by id, in a stable form. */
async function nullSnapshot(): Promise<Record<string, Record<string, string>>> {
  const out: Record<string, Record<string, string>> = {};
  for (const m of models.filter((x) => x.userIdNullable)) {
    const { rows } = await t.query<{ id: string; j: unknown }>(
      `select x.id::text as id, to_jsonb(x) as j from ${q(m.name)} x where user_id is null`,
    );
    out[m.name] = Object.fromEntries(
      rows.map((r) => [r.id, JSON.stringify(r.j)]),
    );
  }
  return out;
}

/** deleteEverything for `userId`, as inkwise_app. */
async function deleteAsApp(userId: string) {
  await t.exec("set role inkwise_app");
  try {
    return await db.forUser(userId, (repo) => repo.account.deleteEverything());
  } finally {
    await t.exec("reset role");
  }
}

describe(PROPERTY, () => {
  it("generates rows for exactly the User_Data_Tables", () => {
    expect(models.map((m) => m.name).sort()).toEqual(
      userDataTables()
        .map((x) => getTableConfig(x).name)
        .sort(),
    );
  });

  it("deleting one user as inkwise_app removes all of its rows, unlinks its usage, and leaves every other row byte-identical", async () => {
    const perTable = fc.record(
      Object.fromEntries(
        models
          .filter((m) => !m.singleton)
          .map((m) => [m.name, fc.nat({ max: 3 })]),
      ),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          seed: fc.integer(),
          users: fc.array(perTable, { minLength: 2, maxLength: 4 }),
          victim: fc.nat(),
          nulls: fc.nat({ max: 2 }),
        }),
        async ({ seed, users, victim, nulls }) => {
          const rnd = prng(seed);
          // Setup as the owner: several users with arbitrary rows in every table.
          const owners: Owner[] = [];
          for (const counts of users) {
            const o = await factory.newOwner();
            for (const m of models) {
              if (m.singleton) continue;
              for (let i = 0; i < (counts[m.name] ?? 0); i++)
                await factory.insertRow(m, o, rnd);
            }
            owners.push(o);
          }
          for (const m of models.filter((x) => x.userIdNullable))
            for (let i = 0; i < nulls; i++)
              await factory.insertRow(m, null, rnd);

          const gone = owners[victim % owners.length]!;
          const others = owners.filter((o) => o !== gone);
          const goneBefore = await factory.snapshot(gone.id);
          const othersBefore = await Promise.all(
            others.map((o) => factory.snapshot(o.id)),
          );
          const nullsBefore = await nullSnapshot();
          // Non-vacuous: the victim owns at least its user, user_key and workspace rows.
          expect(goneBefore.user).toHaveLength(1);
          expect(goneBefore.user_key).toHaveLength(1);

          const result = await deleteAsApp(gone.id);

          // Returned counts equal the rows that existed.
          const { [USAGE_EVENT]: goneUsage = [], ...goneOwned } = goneBefore;
          expect(result.deleted).toEqual(
            Object.fromEntries(
              Object.entries(goneOwned).map(([n, r]) => [n, r.length]),
            ),
          );
          expect(result.usageEventsUnlinked).toBe(goneUsage.length);

          // Zero rows of the deleted user in every table.
          expect(await factory.snapshot(gone.id)).toEqual(
            Object.fromEntries(models.map((m) => [m.name, []])),
          );

          // Its usage_event rows remain, identical except for a null user_id; the null-user
          // rows that were already there are untouched.
          const unlinked = Object.fromEntries(
            goneUsage.map((j) => {
              const row = JSON.parse(j) as Record<string, unknown>;
              return [
                row.id as string,
                JSON.stringify({ ...row, user_id: null }),
              ];
            }),
          );
          const nullsAfter = await nullSnapshot();
          const expectedNulls = {
            ...nullsBefore,
            [USAGE_EVENT]: { ...nullsBefore[USAGE_EVENT], ...unlinked },
          };
          // Compare parsed rows: to_jsonb key order is stable, the spread above is not.
          const parse = (s: Record<string, Record<string, string>>) =>
            Object.fromEntries(
              Object.entries(s).map(([n, rows]) => [
                n,
                Object.fromEntries(
                  Object.entries(rows).map(([id, j]) => [id, JSON.parse(j)]),
                ),
              ]),
            );
          expect(parse(nullsAfter)).toEqual(parse(expectedNulls));

          // Every other user's rows are byte-identical.
          for (const [i, o] of others.entries())
            expect(
              await factory.snapshot(o.id),
              `user ${o.id} changed`,
            ).toEqual(othersBefore[i]);

          // A second delete is a no-op.
          const again = await deleteAsApp(gone.id);
          expect(again.deleted).toEqual(
            Object.fromEntries(Object.keys(goneOwned).map((n) => [n, 0])),
          );
          expect(again.usageEventsUnlinked).toBe(0);
          expect(await nullSnapshot()).toEqual(nullsAfter);
          for (const [i, o] of others.entries())
            expect(await factory.snapshot(o.id)).toEqual(othersBefore[i]);
        },
      ),
      { numRuns: 100 },
    );
  }, 900_000);
});
