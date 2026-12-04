import { encrypt, type KeyWrapper, newDataKey } from "@inkwise/core/crypto";
import { uuidv7 } from "@inkwise/core/ids";
import type { SqlClient } from "./pg.ts";

/**
 * Test-only fixtures. Rows are inserted as the database owner (a superuser, so RLS does not
 * apply to setup); the code under test then runs as `inkwise_app`.
 */
export interface FixtureUser {
  userId: string;
  workspaceId: string;
  dek: Buffer;
}

export async function insertUser(
  client: SqlClient,
  wrapper: KeyWrapper,
  email: string,
): Promise<FixtureUser> {
  const userId = uuidv7();
  const workspaceId = uuidv7();
  const dek = newDataKey();
  const { wrapped, keyVersion } = await wrapper.wrap(dek, { userId });
  await client.query(
    `insert into "user" (id, user_id, email) values ($1, $1, $2)`,
    [userId, email],
  );
  await client.query(`insert into workspace (id, user_id) values ($1, $2)`, [
    workspaceId,
    userId,
  ]);
  await client.query(
    `insert into user_key (user_id, wrapped_dek, kek_version) values ($1, $2, $3)`,
    [userId, wrapped, keyVersion],
  );
  return { userId, workspaceId, dek };
}

/** Inserts a document with an encrypted title and the given updated_at (any timestamptz text). */
export async function insertDocument(
  client: SqlClient,
  owner: FixtureUser,
  title: string,
  updatedAt: string,
  opts: { deleted?: boolean } = {},
): Promise<string> {
  const id = uuidv7();
  const titleEnc = encrypt(owner.dek, title, {
    userId: owner.userId,
    table: "document",
    column: "title_enc",
    rowId: id,
  });
  await client.query(
    `insert into document (id, user_id, workspace_id, genre, title_enc, word_count, updated_at, deleted_at)
     values ($1, $2, $3, 'blog', $4, 10, $5::timestamptz, $6::timestamptz)`,
    [
      id,
      owner.userId,
      owner.workspaceId,
      titleEnc,
      updatedAt,
      opts.deleted ? updatedAt : null,
    ],
  );
  return id;
}

/** Wraps a KeyWrapper and counts unwrap calls (a fake around the external key service). */
export class CountingWrapper implements KeyWrapper {
  unwraps = 0;
  constructor(private readonly inner: KeyWrapper) {}
  wrap(dek: Buffer, owner: { userId: string }) {
    return this.inner.wrap(dek, owner);
  }
  unwrap(wrapped: Buffer, keyVersion: number, owner: { userId: string }) {
    this.unwraps += 1;
    return this.inner.unwrap(wrapped, keyVersion, owner);
  }
}

const seal = (
  owner: FixtureUser,
  table: string,
  column: string,
  rowId: string,
  value: string | Uint8Array,
) => encrypt(owner.dek, value, { userId: owner.userId, table, column, rowId });

/** Inserts a book with an encrypted title. */
export async function insertBook(
  client: SqlClient,
  owner: FixtureUser,
  title: string,
): Promise<string> {
  const id = uuidv7();
  await client.query(
    `insert into book (id, user_id, workspace_id, title_enc) values ($1, $2, $3, $4)`,
    [
      id,
      owner.userId,
      owner.workspaceId,
      seal(owner, "book", "title_enc", id, title),
    ],
  );
  return id;
}

/** Inserts a revision whose state is the given bytes, encrypted. */
export async function insertRevision(
  client: SqlClient,
  owner: FixtureUser,
  documentId: string,
  number: number,
  state: Uint8Array,
  opts: { name?: string } = {},
): Promise<string> {
  const id = uuidv7();
  await client.query(
    `insert into revision (id, user_id, workspace_id, document_id, number, kind, name_enc, state_enc, word_count)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 10)`,
    [
      id,
      owner.userId,
      owner.workspaceId,
      documentId,
      number,
      opts.name ? "named" : "auto",
      opts.name ? seal(owner, "revision", "name_enc", id, opts.name) : null,
      seal(owner, "revision", "state_enc", id, state),
    ],
  );
  return id;
}

/** Inserts a suggestion whose Writer_Text fields are `<label> quote`, `<label> wrong`, and so on. */
export async function insertSuggestion(
  client: SqlClient,
  owner: FixtureUser,
  documentId: string,
  revisionId: string,
  label: string,
  createdAt: string,
): Promise<string> {
  const id = uuidv7();
  const f = (column: string, text: string) =>
    seal(owner, "suggestion", column, id, `${label} ${text}`);
  await client.query(
    `insert into suggestion (id, user_id, workspace_id, document_id, revision_id, anchor_from, anchor_to,
       quote_enc, occurrence, quote_hash, rule_id, category, severity, what_is_wrong_enc, pointer_enc,
       rewrite_enc, help_level, model, prompt_version, created_at, updated_at)
     values ($1, $2, $3, $4, $5, 'AQID', 'BAUG', $6, 1, $7, 'say-it-once', 'repetition', 'low', $8, $9, $10,
       '1', 'gemini-4-neon', 'grammar/v1', $11::timestamptz, $11::timestamptz)`,
    [
      id,
      owner.userId,
      owner.workspaceId,
      documentId,
      revisionId,
      f("quote_enc", "quote"),
      "0".repeat(64),
      f("what_is_wrong_enc", "wrong"),
      f("pointer_enc", "pointer"),
      f("rewrite_enc", "rewrite"),
      createdAt,
    ],
  );
  return id;
}

/** Inserts a usage_event row for `userId` (null: a system or eval call) at `createdAt`. */
export async function insertUsageEvent(
  client: SqlClient,
  userId: string | null,
  createdAt: string,
): Promise<string> {
  const id = uuidv7();
  await client.query(
    `insert into usage_event (id, user_id, env, route, model, prompt_version, tokens_in, tokens_cached,
       tokens_out, tokens_thinking, cost_micros, latency_ms, attempts, status, created_at)
     values ($1, $2, 'local', 'grammar', 'gemini-4-neon', 'grammar/v1', 100, 0, 20, 0, 42, 300, 1, 'ok',
       $3::timestamptz)`,
    [id, userId, createdAt],
  );
  return id;
}
