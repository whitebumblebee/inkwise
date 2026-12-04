import type { PGlite } from "@electric-sql/pglite";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable, type PgColumn } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migratedPglite } from "../testing/pglite.ts";
import * as schema from "./index.ts";
import { userDataTables } from "./registry.ts";

// The schema catalog (spec 01 Requirements 5.1, 5.2, 5.3, 5.5, 5.8, 5.9, 6.2, 7.1): checks on
// the Drizzle schema, plus the same facts on a database built from the real migrations, so a
// hand-written migration can't drift from the schema.

const allTables = (Object.values(schema) as unknown[])
  .filter((v): v is PgTable => is(v, PgTable))
  .map((t) => getTableConfig(t));
const config = (name: string) => {
  const t = allTables.find((c) => c.name === name);
  if (!t) throw new Error(`no table ${name} in the schema`);
  return t;
};
const column = (table: string, name: string): PgColumn => {
  const c = config(table).columns.find((col) => col.name === name);
  if (!c) throw new Error(`no column ${table}.${name}`);
  return c;
};
const columnNames = (table: string) => config(table).columns.map((c) => c.name).sort();
const userTables = userDataTables().map((t) => getTableConfig(t));

/**
 * Every plaintext `text`/`jsonb` column allowed in a User_Data_Table, with why it holds no
 * Writer_Text (design "Writer_Text column inventory"). Adding a plaintext column means adding
 * it here on purpose, after review; otherwise it belongs in an `_enc` column.
 */
const PLAINTEXT_ALLOW_LIST: Record<string, string> = {
  "user.email": "account email (design allow-list: email)",
  "user.name": "display name from Google (design allow-list: name)",
  "user.image": "avatar URL from Google (design allow-list: image)",
  "user.signup_source": "system label: open | allowlist (reviewed in task 2.2)",
  "workspace.name": "workspace label, default 'Personal'; not editable in spec 01 (reviewed in task 2.2)",
  "account.type": "Auth.js provider type, e.g. oauth | email (design allow-list: ids)",
  "account.provider": "provider id, e.g. google (design allow-list: ids)",
  "account.provider_account_id": "the provider's account id (design allow-list: ids)",
  "session.session_token_hash": "sha256 hex of the session token (reviewed in task 2.2)",
  "suggestion.anchor_from": "base64 Yjs relative position, no text (design allow-list: anchor_*)",
  "suggestion.anchor_to": "base64 Yjs relative position, no text (design allow-list: anchor_*)",
  "suggestion.quote_hash": "keyed HMAC of the quote, 64 hex (reviewed in task 2.2)",
  "suggestion.rule_id": "rubric rule id (design allow-list: rule_id)",
  "suggestion.model": "model id (design allow-list: model)",
  "suggestion.prompt_version": "prompt version string (design allow-list: prompt_version)",
  "skill_state.rule_id": "rubric rule id (design allow-list: rule_id)",
  "skill_state.state": "HelpState counters and day stamps only (design allow-list: state)",
  "usage_event.route": "AI route name (design allow-list: route)",
  "usage_event.model": "model id (design allow-list: model)",
  "usage_event.prompt_version": "prompt version string (design allow-list: prompt_version)",
  "ai_spend_day.scope_key": "total | route:<route> | user:<uuid> (design allow-list: scope_key)",
  "ai_spend_day.route": "AI route name (design allow-list: route)",
  "ai_spend_reservation.route": "AI route name (design allow-list: route)",
  "ai_spend_reservation.scope_keys": "the scope_key values reserved against (reviewed in task 2.2)",
};
/** Text-like SQL types. Enum columns report their enum name, bytea is ciphertext. */
const isTextLike = (sqlType: string) =>
  /^(text|varchar|character varying|char|character|json|jsonb|citext)\b/i.test(sqlType);

let db: PGlite;
beforeAll(async () => {
  ({ client: db } = await migratedPglite());
}, 60_000);
afterAll(async () => {
  await db.close();
});

describe("schema catalog: User_Data_Tables", () => {
  it("every User_Data_Table has a uuid user_id; only usage and budget rows may have none", () => {
    expect(userTables.length).toBeGreaterThanOrEqual(14);
    const nullable: string[] = [];
    for (const t of userTables) {
      const userId = column(t.name, "user_id");
      expect(userId.getSQLType(), `${t.name}.user_id`).toBe("uuid");
      if (!userId.notNull) nullable.push(t.name);
    }
    // usage_event: system calls, evals and unlinked rows; ai_spend_*: total and route scopes.
    expect(nullable.sort()).toEqual(["ai_spend_day", "ai_spend_reservation", "usage_event"]);
  });

  it("every User_Data_Table declares RLS policies in the schema", () => {
    for (const t of userTables) {
      expect(t.policies.length, `${t.name} policies`).toBeGreaterThan(0);
    }
  });

  it("after the migrations, every User_Data_Table has row level security enabled and forced", async () => {
    const { rows } = await db.query<{ relname: string; enabled: boolean; forced: boolean }>(
      `select c.relname, c.relrowsecurity as enabled, c.relforcerowsecurity as forced
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r' and c.relname = any($1)
        order by c.relname`,
      [userTables.map((t) => t.name)],
    );
    expect(rows.map((r) => r.relname)).toEqual(userTables.map((t) => t.name).sort());
    for (const r of rows) expect({ table: r.relname, enabled: r.enabled, forced: r.forced })
      .toEqual({ table: r.relname, enabled: true, forced: true });
  });

  it("has no plaintext text or jsonb column outside the reviewed allow-list", () => {
    const found = userTables
      .flatMap((t) => t.columns.filter((c) => isTextLike(c.getSQLType())).map((c) => `${t.name}.${c.name}`))
      .sort();
    // Both ways: a new plaintext column fails, and so does a stale allow-list entry.
    expect(found).toEqual(Object.keys(PLAINTEXT_ALLOW_LIST).sort());
  });

  it("the database agrees: no other text-like column exists in a User_Data_Table", async () => {
    const { rows } = await db.query<{ col: string }>(
      `select table_name || '.' || column_name as col
         from information_schema.columns
        where table_schema = 'public' and table_name = any($1)
          and (data_type in ('text', 'character varying', 'character', 'json', 'jsonb')
               or (data_type = 'ARRAY' and udt_name in ('_text', '_varchar', '_json', '_jsonb')))
        order by 1`,
      [userTables.map((t) => t.name)],
    );
    expect(rows.map((r) => r.col).sort()).toEqual(Object.keys(PLAINTEXT_ALLOW_LIST).sort());
  });

  it("every `_enc` column is bytea", () => {
    for (const t of allTables) {
      for (const c of t.columns.filter((col) => col.name.endsWith("_enc"))) {
        expect(c.getSQLType(), `${t.name}.${c.name}`).toBe("bytea");
      }
    }
  });
});

describe("schema catalog: ids, times and money (Requirement 5.9)", () => {
  /** Tables whose key is not an `id` column, by design. */
  const NO_ID_COLUMN = ["app_meta", "user_key", "verification_token"];

  it("every `id` is a uuid primary key with no database default, so app code supplies UUIDv7", () => {
    const withoutId: string[] = [];
    for (const t of allTables) {
      const id = t.columns.find((c) => c.name === "id");
      if (!id) {
        withoutId.push(t.name);
        continue;
      }
      expect(
        { type: id.getSQLType(), primary: id.primary, hasDefault: id.hasDefault },
        `${t.name}.id`,
      ).toEqual({ type: "uuid", primary: true, hasDefault: false });
    }
    expect(withoutId.sort()).toEqual(NO_ID_COLUMN);
  });

  it("the database agrees: no `id` column has a default (no gen_random_uuid v4 ids)", async () => {
    const { rows } = await db.query<{ col: string; data_type: string; column_default: string | null }>(
      `select table_name || '.id' as col, data_type, column_default
         from information_schema.columns
        where table_schema = 'public' and column_name = 'id'
        order by 1`,
    );
    expect(rows.length).toBe(allTables.length - NO_ID_COLUMN.length);
    for (const r of rows) expect(r, r.col).toEqual({ col: r.col, data_type: "uuid", column_default: null });
  });

  it("every timestamp column is timestamptz, in the schema and in the database", async () => {
    for (const t of allTables) {
      for (const c of t.columns.filter((col) => /^(timestamp|time)\b/.test(col.getSQLType()))) {
        expect(c.getSQLType(), `${t.name}.${c.name}`).toBe("timestamp with time zone");
      }
    }
    const { rows } = await db.query<{ col: string }>(
      `select table_name || '.' || column_name as col from information_schema.columns
        where table_schema = 'public'
          and data_type in ('timestamp without time zone', 'time without time zone', 'time with time zone')`,
    );
    expect(rows).toEqual([]);
  });

  it("money is integer micro-dollars, and no column is numeric, real, double or money", async () => {
    const money = allTables
      .flatMap((t) =>
        t.columns
          .filter((c) => /micros|cost|price|amount|spend/.test(c.name))
          .map((c) => ({ col: `${t.name}.${c.name}`, type: c.getSQLType() })),
      )
      .sort((a, b) => a.col.localeCompare(b.col));
    expect(money).toEqual([
      { col: "ai_spend_day.reserved_micros", type: "bigint" },
      { col: "ai_spend_day.settled_micros", type: "bigint" },
      { col: "ai_spend_reservation.actual_micros", type: "bigint" },
      { col: "ai_spend_reservation.micros", type: "bigint" },
      { col: "usage_event.cost_micros", type: "bigint" },
    ]);
    const { rows } = await db.query<{ col: string }>(
      `select table_name || '.' || column_name as col from information_schema.columns
        where table_schema = 'public' and data_type in ('numeric', 'real', 'double precision', 'money')`,
    );
    expect(rows).toEqual([]);
  });
});

describe("schema catalog: tables and values later specs rely on", () => {
  it("has the Auth.js tables, storing no OAuth or session tokens (Requirement 5.1)", () => {
    expect(columnNames("account")).toEqual(
      ["created_at", "id", "provider", "provider_account_id", "type", "user_id"],
    );
    expect(columnNames("session")).toEqual(
      ["created_at", "expires", "id", "session_token_hash", "user_id"],
    );
    expect(columnNames("verification_token")).toEqual(
      ["created_at", "expires", "identifier", "token"],
    );
    const vt = config("verification_token");
    expect(vt.primaryKeys.map((pk) => pk.columns.map((c) => c.name))).toEqual([["identifier", "token"]]);
    expect(column("session", "session_token_hash").isUnique).toBe(true);
    const accountKey = config("account").indexes.find((i) => i.config.unique);
    expect(accountKey?.config.columns.map((c) => (c as PgColumn).name)).toEqual(["provider", "provider_account_id"]);
  });

  it("keeps the document genre, platform, book_id and position (Requirement 5.2)", () => {
    expect(schema.genre.enumValues).toEqual([
      "script",
      "blog",
      "social_post",
      "novel_chapter",
      "short_story",
      "technical",
      "email",
    ]);
    expect(schema.socialPlatform.enumValues).toEqual(["x", "linkedin", "instagram"]);
    expect(column("document", "genre").getSQLType()).toBe("genre");
    expect(column("document", "platform").getSQLType()).toBe("social_platform");
    const bookId = column("document", "book_id");
    expect({ type: bookId.getSQLType(), notNull: bookId.notNull }).toEqual({ type: "uuid", notNull: false });
    const fk = config("document").foreignKeys.find((f) => f.reference().columns.some((c) => c.name === "book_id"));
    expect(fk && getTableConfig(fk.reference().foreignTable).name).toBe("book");
    const position = column("document", "position");
    expect({ type: position.getSQLType(), notNull: position.notNull }).toEqual({ type: "integer", notNull: false });
  });

  it("keeps revision.origin and its values (Requirement 5.3)", () => {
    expect(schema.revisionOrigin.enumValues).toEqual(["writer", "show_me", "write_for_me", "mixed"]);
    const origin = column("revision", "origin");
    expect({ type: origin.getSQLType(), notNull: origin.notNull, default: origin.default }).toEqual({
      type: "revision_origin",
      notNull: true,
      default: "writer",
    });
  });

  it("the database enums hold the same values", async () => {
    const { rows } = await db.query<{ typname: string; labels: string[] }>(
      `select t.typname, array_agg(e.enumlabel order by e.enumsortorder) as labels
         from pg_type t join pg_enum e on e.enumtypid = t.oid
        where t.typname in ('genre', 'social_platform', 'revision_origin')
        group by t.typname order by t.typname`,
    );
    expect(rows).toEqual([
      { typname: "genre", labels: schema.genre.enumValues },
      { typname: "revision_origin", labels: schema.revisionOrigin.enumValues },
      { typname: "social_platform", labels: schema.socialPlatform.enumValues },
    ]);
  });

  it("has the Global_Registry tables keyed by rule id and by genre with version (Requirement 5.5)", () => {
    expect(columnNames("rule")).toEqual(
      ["body", "content_hash", "id", "retired", "rubric_version", "rule_id", "synced_at"],
    );
    expect(columnNames("genre_pack")).toEqual(
      ["body", "content_hash", "genre", "id", "synced_at", "version"],
    );
    const uniqueOn = (table: string) =>
      config(table)
        .indexes.filter((i) => i.config.unique)
        .map((i) => i.config.columns.map((c) => (c as PgColumn).name));
    expect(uniqueOn("rule")).toEqual([["rule_id", "content_hash"]]);
    expect(uniqueOn("genre_pack")).toEqual([["genre", "content_hash"]]);
    expect(column("genre_pack", "genre").getSQLType()).toBe("genre");
    expect(column("genre_pack", "version").getSQLType()).toBe("integer");
    expect(column("rule", "body").getSQLType()).toBe("jsonb");
    // Registries hold no user data.
    expect(columnNames("rule")).not.toContain("user_id");
    expect(columnNames("genre_pack")).not.toContain("user_id");
  });

  it("has ai_spend_day with reserved and settled micros per env, day, route and user (Requirement 5.8)", () => {
    expect(columnNames("ai_spend_day")).toEqual([
      "day",
      "env",
      "id",
      "reserved_micros",
      "route",
      "scope_key",
      "settled_micros",
      "updated_at",
      "user_id",
    ]);
    expect(column("ai_spend_day", "env").getSQLType()).toBe("env_name");
    expect(column("ai_spend_day", "day").getSQLType()).toBe("date");
    for (const name of ["reserved_micros", "settled_micros"]) {
      const c = column("ai_spend_day", name);
      expect({ notNull: c.notNull, default: c.default }, name).toEqual({ notNull: true, default: 0 });
    }
    const unique = config("ai_spend_day").indexes.filter((i) => i.config.unique);
    expect(unique.map((i) => i.config.columns.map((c) => (c as PgColumn).name))).toEqual([
      ["env", "day", "scope_key"],
    ]);
  });
});
