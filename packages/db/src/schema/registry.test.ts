import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "./index.ts";
import { encryptedColumns, userDataTables } from "./registry.ts";

// Requirements 5.4, 5.6, 7.1: the User_Data_Table list and the Writer_Text inventory.
const nameOf = (t: PgTable) => getTableConfig(t).name;

describe("schema registry helpers", () => {
  it("userDataTables lists every exported table with user_id, and nothing else", () => {
    const fromSchema = (Object.values(schema) as unknown[])
      .filter((v): v is PgTable => is(v, PgTable))
      .filter((t) => getTableConfig(t).columns.some((c) => c.name === "user_id"))
      .map(nameOf)
      .sort();
    expect(userDataTables().map(nameOf).sort()).toEqual(fromSchema);
    for (const global of ["rule", "genre_pack", "app_meta", "verification_token"]) {
      expect(userDataTables().map(nameOf)).not.toContain(global);
    }
  });

  it("userDataTables puts every parent before its children", () => {
    const order = userDataTables().map(nameOf);
    for (const t of userDataTables()) {
      for (const fk of getTableConfig(t).foreignKeys) {
        const parent = nameOf(fk.reference().foreignTable);
        if (parent !== nameOf(t)) expect(order.indexOf(parent), `${parent} before ${nameOf(t)}`).toBeLessThan(order.indexOf(nameOf(t)));
      }
    }
    expect(order[0]).toBe("user");
  });

  it("encryptedColumns matches the design's Writer_Text column inventory", () => {
    expect(encryptedColumns()).toEqual({
      book: ["title_enc"],
      document: ["title_enc", "intent_enc"],
      revision: ["name_enc", "state_enc"],
      suggestion: ["quote_enc", "what_is_wrong_enc", "pointer_enc", "rewrite_enc", "evidence_enc"],
      writer_profile: ["traits_enc", "summary_enc"],
    });
  });
});
