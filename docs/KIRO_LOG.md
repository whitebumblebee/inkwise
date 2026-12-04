# KIRO_LOG

One entry per task (written as part of the definition of done), per checkpoint and per spec
close. Each entry: what was done, the Kiro features used and what they caught, evidence
(gate output, eval numbers, cost), and **what is NOT done**. `#writeup` turns this into the
Devpost write-up.

## 2026-12-04 · Spec 01 Foundation · CHECKPOINT A (task 4): data layer, isolation, encryption, document schema

Status: **checkpoint**, waiting for the product owner. Covers tasks 1.1–3.3. Task 5 not started.

### What was done, per task

- **1.1 RLS policies and the app role.** `packages/db/src/schema/rls.ts` (`ownRows`, `systemRows` on
  `nullif(current_setting('app.user_id', true), '')::uuid`); policies on `user`, `workspace`,
  `user_key`, `book`, `document`, `revision`, `usage_event`. Migrations `0001` (generated policies) and
  `0002_roles_grants_force_rls.sql` (custom: `inkwise_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
NOBYPASSRLS NOINHERIT`, grants, default privileges, `ENABLE` + `FORCE` RLS; no password).
  Test: `packages/db/src/migrations.rls.test.ts` (fails on `0000` alone, passes after).
- **1.2 KeyWrapper change and Cloud KMS.** `KeyWrapper.wrap(dek, { userId }) → { wrapped, keyVersion }`,
  `unwrap(wrapped, keyVersion, { userId })`; `packages/core/src/crypto/kms.ts` (`KmsKeyWrapper`, AAD
  `user_key|<userId>`, CRC32C checks, key version from `/cryptoKeyVersions/<n>`, network/5xx →
  `KeysUnavailableError`); `select.ts` (`selectKeyWrapper`, `assertKeyWrapperAllowed`). Tests:
  `kms.test.ts` (fake KMS client in `fake-kms.ts`), `select-key-wrapper.test.ts`.
- **1.3 `db.forUser`, `withSystem`, codec, key source, documents repo.** `packages/db/src/client.ts`
  (`assertRuntimeRole`), `repo/scope.ts` (transaction + `set_config('app.user_id', $1, true)`),
  `repo/keys.ts` (one unwrap per request, DEK zero-filled at scope end), `repo/codec.ts` (AAD
  `user_id|table|column|row_id`), `repo/cursor.ts`, `repo/documents.ts`; `migrate.ts` reads
  `DATABASE_URL_MIGRATE` only. Tests: `client.test.ts`, `scope.test.ts` (setting is transaction-local
  on one connection), `migrate.test.ts`, `documents.test.ts`.
- **1.4 Property 6, per-user isolation:** `packages/db/src/repo/isolation.property.test.ts` with
  `packages/db/src/testing/pg.ts`. **1.5 Property 9, Writer_Text round trip:** `repo/codec.property.test.ts`
  (Local and KMS wrappers). **1.6 Property 10, one unwrap per request:** `repo/keys.property.test.ts`.
  **1.7 Property 11, paging:** `repo/paging.property.test.ts`.
- **2.1 Core data model.** `schema/{auth,review,learning,registry,budget,meta}.ts`; `user.admitted_at`,
  `user_waitlist_idx`, `usage_status` `cancelled`, `usage_event.provider_ms`. Migrations `0003`
  (generated) and `0004_force_rls_new_tables.sql` (FORCE, REVOKEs on `rule`, `genre_pack`, `app_meta`
  writes and `writer_profile` UPDATE).
- **2.2 Catalog, additive check, data-model doc.** `schema/catalog.test.ts`, `migrations.additive.test.ts`
  (pins `0000` hash; no `DROP COLUMN`/`DROP TABLE`/`RENAME`), `docs.ts` prints SQL defaults,
  `docs.test.ts` keeps `docs/data-model.md` equal to the generator.
- **2.3 Repositories.** `repo/{books,revisions,suggestions,profiles,skill-states,usage-read}.ts` with tests.
- **2.4 Property 22:** `repo/profiles.property.test.ts`.
- **2.5 Queries only in the repository.** `no-restricted-imports` in `eslint.config.mjs`; `scope.test.ts`
  checks `withSystem`/`app.system` use and schema imports, each proven on a violating fixture.
- **3.1 Document schema.** `packages/core/src/doc/{schema,validate,words,index}.ts`, `./doc` export;
  `validate.test.ts`, `imports.test.ts`. **3.2 Yjs converter:** `doc/yjs.ts`, `yjs.test.ts`.
  **3.3 Property 18:** `doc/doc.property.test.ts`.

### Docs checked

Drizzle RLS (`pg/rls.mdx`), Drizzle transactions, `getTableConfig`; Cloud KMS encrypt/decrypt and
data-integrity guidelines; prosemirror-model (Context7); TipTap StarterKit and Collaboration (Context7);
y-prosemirror 1.3.7 source (`src/lib.js`, `src/plugins/sync-plugin.js`).

### New dependencies, and why

- `@google-cloud/kms` 6.4.0 (packages/core): Requirement 7.6 needs Cloud KMS wrapping; Google's official
  client. CRC32C is implemented in-house instead of adding `fast-crc32c`.
- `prosemirror-model` 1.25.13 and `yjs` 13.6.33 (packages/core): editor, sync and seed share one schema;
  Yjs is the stack's CRDT, same version as apps/sync.
- `y-prosemirror` 1.3.7, dev only (packages/core): reference format for Property 18. Its peers
  `prosemirror-state` 1.4.4, `prosemirror-view` 1.44.1, `prosemirror-transform` 1.12.8 were auto-installed.

### Evidence (run 4 Dec 2026, 18:44)

- `pnpm gate`: typecheck, lint, test (45 files, 274 tests passed), build, e2e (4 passed). Exit 0.
- `pnpm vitest run packages/db/src/repo/isolation.property.test.ts` (all migrations): 2 passed.
- `INKWISE_ISOLATION_MIGRATIONS=1` (migration `0000` only): fails, **but not with a leak.** It fails with
  `relation "account" does not exist` (42P01), because the test enumerates the current schema's tables and
  task 2.1's tables do not exist under `0000`. The failure no longer demonstrates the RLS leak it was meant
  to show. Raised with the product owner below; the test was not changed at this checkpoint.
- Encryption: `codec.property.test.ts` + `packages/core/src/crypto`: 4 files, 25 tests passed.
- Screenshots (home page, unchanged): `docs/screenshots/01-foundation/checkpoint-a/home-phone-375.png`,
  `docs/screenshots/01-foundation/checkpoint-a/home-desktop-1440.png`. No sideways scroll (e2e asserts it).
- No AI route touched, so no eval. No deploy, sync, jobs or extension change, so no staging check.

### Kiro features used

Spec workflow (requirements → design → tasks), spec-task subagents per task, steering (tech, structure,
db, spec-standards), the data-model regeneration hook.

### What is NOT done

- Real Neon pooler and real Cloud KMS not yet exercised (task 23). Tests ran on PGlite only; the
  `DATABASE_URL_TEST` path in `packages/db/src/testing/pg.ts` has never run against real Postgres (no
  Inkwise Postgres container).
- No auth, no screens.
- `scripts/deploy-staging.sh` (~line 49) still passes `DATABASE_URL=$ENV-database-url:latest` to the
  migrate job, but `migrate.ts` now requires `DATABASE_URL_MIGRATE`. The next staging migrate job will
  fail until task 17/21 updates it. **Do not deploy before then.**
- `packages/db/src/seed/cli.ts` still uses `LocalKeyWrapper` and `DATABASE_URL` (task 5). No service calls
  `selectKeyWrapper` / `assertRuntimeRole` at startup yet.
- Seed still stores encrypted plain-text state, not Yjs (task 5, Requirement 12.7).
- TipTap v3 emits extra attrs (orderedList `type`, link `target`/`rel`/`class`) that the Doc_Schema
  rejects; spec 02 must configure TipTap or extend the schema.
- `workspace.name` is plaintext (allow-listed); if workspaces become renamable it should be `name_enc`.
- Minor: `cursor.ts` rejects years < 100 (`Date.UTC` quirk); `mailto:` addresses whose local part starts
  with `/` are rejected by `isAllowedHref`; KMS checksum mismatches are not retried; `export * as schema`
  remains in `packages/db/src/index.ts` (lint blocks its use outside packages/db).
- The isolation test's evidence mode (`INKWISE_ISOLATION_MIGRATIONS=1`) no longer shows the leak (above).
- Design departures: `systemRows` sets USING / WITH CHECK only where Postgres allows them; migrations are
  `0001`–`0004`, not `0001`/`0002`; `LocalKeyWrapper` AAD is `user_id=<id>|user_key|wrapped_dek|<id>`
  while `KmsKeyWrapper`'s is `user_key|<userId>`; list methods take `{ cursor, limit }`; `documents.get`
  returns soft-deleted documents with `deletedAt`; NOT NULL choices in 2.1; allow-list entries
  (`user.signup_source`, `workspace.name`, `session.session_token_hash`, `suggestion.quote_hash`,
  `ai_spend_reservation.scope_keys`, `account.type`/`provider`/`provider_account_id`) need product-owner
  confirmation.
- `.kiro/steering/db.md` names the isolation test `packages/db/src/isolation.test.ts`; the real path is
  `packages/db/src/repo/isolation.property.test.ts`. Steering not edited; flagged.
