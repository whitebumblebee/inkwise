# Implementation Plan: 01 Foundation

## Overview

The plan builds the foundation in thin vertical slices on top of the Session 0 skeleton.
Task 1 proves the riskiest unknown end to end: migrations with RLS enabled and forced, the
non-owner `inkwise_app` role, `db.forUser` with a transaction-local `set_config` (the only
form that is safe under Neon's PgBouncer transaction pooling), and envelope encryption with
the Cloud KMS key wrapper (AAD and key version). It ends with a user A / user B isolation
test that runs as `inkwise_app` and an encrypted write followed by a decrypted read. Later
tasks add the rest of the data model, the document schema, the seed and its production
guard, the rubric, the Suggestion contract, the logger, the gateway, the budget store,
auth, the screens, the staging deploy, and the end-to-end journeys.

Language: TypeScript (strict), as in design.md. Tests sit next to the code (`x.test.ts`,
`x.property.test.ts`). Every property test uses fast-check 4 with at least 100 runs and is
tagged `Feature: 01-foundation, Property N: <title>`.

### Rules that apply to every task

- **Definition of done (tech.md).** A task is done only with evidence, pasted in the task's
  KIRO_LOG note: a test that fails without the change and passes with it; `pnpm gate`
  output; screenshots at 375 px and 1440 px of every screen touched (next to the design, or
  flagged "no design, built from tokens"); the smoke eval with its cost if an AI route or a
  prompt is touched; the failure paths named in the task tested; and what is NOT done.
- **Docs first.** Before coding against Auth.js, the Google Gen AI SDK, Cloud Run, Cloud KMS,
  Next.js `proxy`, Drizzle RLS or y-prosemirror, check the real docs (Context7 or the
  official docs) and record the page in the task's KIRO_LOG note. Never guess an API.
- **Dependencies.** No new dependency without saying why in the task's KIRO_LOG note. The
  ones this plan adds are named in their tasks, pinned to exact versions.
- **Migrations are additive.** `0000` is never edited. Migration numbers follow generation
  order, so the design's `0001` (generated) and `0002` (custom) may become several files;
  each new table gets its `FORCE ROW LEVEL SECURITY` line in a custom migration.
- **Never** run `git commit` or `git push`. Never read or write `.env.local`; never handle
  passwords. Every gcloud command and script uses
  `CLOUDSDK_CONFIG="$HOME/.config/gcloud-inkwise"` and starts with
  `source scripts/lib/guard-gcloud.sh`.
- **Sentry v11 wiring (product-owner note 2).** Any task that edits
  `scripts/gcp-bootstrap.sh`, `cloudbuild.yaml` or `scripts/deploy-staging.sh` reads the
  file first and keeps intact: the `sentry-auth-token` secret and its build-SA grant in
  bootstrap; `_NEXT_PUBLIC_SENTRY_DSN`, `_ENV`, `NEXT_PUBLIC_SENTRY_RELEASE=${_TAG}` and the
  source-map comment block in `cloudbuild.yaml`; `_NEXT_PUBLIC_SENTRY_DSN`, `_ENV`,
  `SENTRY_RELEASE=$TAG` and every `staging-sentry-dsn` (`$ENV-sentry-dsn`) use in
  `deploy-staging.sh`. The task's evidence includes the script test in task 17.1 / 21.1
  that asserts these lines are present and unchanged.
- **Tests prove behaviour.** Never weaken an assertion, never hide a failure in a
  catch-all, never write import-only tests, never mock the unit under test (fakes of
  external dependencies such as the KMS client, the Gemini client or Resend are allowed).

## Tasks

- [ ] 1. Prove RLS, the app role, `db.forUser` and KMS envelope encryption end to end
  - [ ] 1.1 Add RLS policies to the existing tables and the role, grant and FORCE migration
    - Check the Drizzle 0.45 `pgPolicy` / `enableRLS` docs (Context7) before writing code.
    - Create `packages/db/src/schema/rls.ts` with `ownRows(name, userIdColumn)` and
      `systemRows(name, purpose, forCmd)`, using
      `nullif(current_setting('app.user_id', true), '')::uuid` (design §1).
    - Add policies to `user` (`user_id = id`, system `auth`), `workspace` and `user_key`
      (own rows, system `auth` insert), `book`, `document`, `revision` (own rows), and
      `usage_event` (select own non-null rows, update own only to null `user_id`, system
      `usage` insert and select) in `packages/db/src/schema/{identity,writing,usage}.ts`.
    - Generate the policy migration with `pnpm db:generate`, then add the custom migration
      `packages/db/drizzle/0002_roles_grants_force_rls.sql` (`drizzle-kit generate --custom`):
      create `inkwise_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT`
      if missing, grants, default privileges, and `ENABLE` + `FORCE` on every table with
      `user_id`. No password in any migration.
    - Tests: `packages/db/src/migrations.rls.test.ts` runs every migration on PGlite and
      asserts `relrowsecurity` and `relforcerowsecurity` for every table with `user_id`, and
      that `inkwise_app` has `rolbypassrls = false`, `rolsuper = false` and owns no table.
      It fails on migration `0000` alone and passes after.
    - _Requirements: 5.10, 6.2, 6.3, 6.6_
  - [ ] 1.2 Change the KeyWrapper signature and add `KmsKeyWrapper` and wrapper selection
    - Check the Cloud KMS Node client docs (`KeyManagementServiceClient.encrypt` / `decrypt`,
      `additionalAuthenticatedData`, `ciphertextCrc32c`, the response `name`) before coding.
    - In `packages/core/src/crypto/index.ts` change `KeyWrapper.wrap` to
      `wrap(dek, { userId }) → { wrapped, keyVersion }` and `unwrap(wrapped, keyVersion, { userId })`
      (approved change); update `LocalKeyWrapper`, `packages/core/src/crypto/crypto.property.test.ts`,
      and the callers in `packages/db/src/seed/heavy.ts` and `packages/db/src/seed/run.ts`.
    - Create `packages/core/src/crypto/kms.ts`: `KmsKeyWrapper` with AAD `user_key|<userId>`,
      the CRC32C check, `keyVersion` parsed from the trailing `/cryptoKeyVersions/<n>`, and
      network or 5xx errors mapped to `KeysUnavailableError` (code `keys_unavailable`).
      `@google-cloud/kms` is imported only here.
    - Add `selectKeyWrapper(env)` and `assertKeyWrapperAllowed`: KMS when `KMS_KEY_NAME` is
      set; throws `LocalKeyWrapper is for local development only` when `INKWISE_ENV` is
      `staging` or `production` and the wrapper would be local.
    - New dependency: `@google-cloud/kms` (exact version) in `packages/core/package.json`,
      because Requirement 7.6 needs Cloud KMS wrapping and this is Google's official client.
      Export `./crypto` unchanged.
    - Tests: `packages/core/src/crypto/kms.test.ts` with a fake KMS client object (a fake of
      the dependency): the request carries the CryptoKey name and AAD, `keyVersion` is
      parsed, a CRC mismatch is rejected, an `UNAVAILABLE` error becomes
      `KeysUnavailableError` with no key material in its message, and an old enabled
      version still unwraps. `select-key-wrapper.test.ts` covers the startup refusal.
    - _Requirements: 7.6, 7.7, 7.8, 7.9_
  - [ ] 1.3 Build `db.forUser`, `withSystem`, the field codec, the per-request key source and the first repository
    - Create `packages/db/src/client.ts` (runtime pool from `DATABASE_URL` only, and
      `assertRuntimeRole(pool, env)` per design §1), `packages/db/src/repo/scope.ts`
      (`forUser` opens a transaction and runs `select set_config('app.user_id', $1, true)`
      first; `withSystem(pool, purpose, fn)` does the same for `app.system`),
      `repo/keys.ts` (`KeySource`: unwraps the DEK at most once per request, zero-fills it
      when the scope ends), `repo/codec.ts` (AAD `user_id|table|column|row_id`),
      `repo/cursor.ts` (`encodeCursor` / `decodeCursor`, bad cursor means first page),
      `repo/documents.ts` (`list({ cursor })` with at most 50 items ordered
      `(updated_at desc, id desc)`, `get(id)` returning `null` for another user's id),
      `repo/index.ts`, and export them from `packages/db/src/index.ts`.
    - Change `packages/db/src/migrate.ts` to read `DATABASE_URL_MIGRATE` only and exit with
      `DATABASE_URL_MIGRATE is not set` when it is missing.
    - Tests: `client.test.ts` (`assertRuntimeRole` refuses owner, `BYPASSRLS` and
      table-owning roles in `staging`/`production`, warns in `local`); `scope.test.ts`
      proves `app.user_id` is transaction-local by running two transactions on the same
      connection and asserting the second sees no `app.user_id` (the behaviour PgBouncer
      transaction mode needs); `migrate.test.ts` for the missing-variable exit;
      `documents.test.ts` for the 50-item limit, ordering and the `null` on a foreign id.
    - _Requirements: 6.1, 6.3, 6.7, 6.10, 7.2, 7.3, 7.10_
  - [ ] 1.4 Write the property test for per-user isolation
    - **Property 6: Per-user isolation across every repository method**
    - File: `packages/db/src/repo/isolation.property.test.ts`, with a shared helper
      `packages/db/src/test/pg.ts` (PGlite by default, real Postgres when
      `DATABASE_URL_TEST` is set). Each query opens with `SET LOCAL ROLE inkwise_app`.
    - Enumerate every Drizzle table with a `user_id` column, so later tables are covered
      automatically. Generate rows for A and B; assert every `UserRepo` method under A
      returns, updates and deletes none of B's rows; a raw `select *` with no `user_id`
      filter under `app.user_id = A` returns none of B's rows; with no `app.user_id` it
      returns zero rows and inserts fail; `usage_event` reads never return null-user rows.
      Control: the same raw select as the owner without `SET ROLE` returns B's rows.
    - **Validates: Requirements 6.1, 6.4, 6.5, 6.6, 6.9**
  - [ ] 1.5 Write the property test for the Writer_Text round trip
    - **Property 9: Writer_Text survives a write-then-read round trip**
    - File: `packages/db/src/repo/codec.property.test.ts`. Write a document title through
      `forUser` as `inkwise_app`, read it back decrypted; run once with `LocalKeyWrapper`
      and once with `KmsKeyWrapper` over the fake KMS client. A ciphertext copied to another
      row, column or user fails with `DecryptError` whose message holds no ciphertext or
      plaintext.
    - **Validates: Requirements 7.2, 7.3, 7.4, 7.5**
  - [ ] 1.6 Write the property test for one unwrap per request
    - **Property 10: A request unwraps the Data_Key at most once**
    - File: `packages/db/src/repo/keys.property.test.ts`. For any sequence of repository
      calls within one request scope, a counting fake `KeyWrapper` records at most one
      `unwrap`.
    - **Validates: Requirements 7.10**
  - [ ] 1.7 Write the property test for paging
    - **Property 11: Paging returns every row once in a stable order**
    - File: `packages/db/src/repo/paging.property.test.ts`. Paging `documents.list` to the
      end returns every document exactly once in non-increasing `(updated_at, id)` order,
      no page above 50, and `decodeCursor(encodeCursor(x))` equals `x`.
    - **Validates: Requirements 6.10, 8.5**
  - Evidence: the isolation test failing on migration `0000` alone and passing after
    (output pasted); the KMS unit tests; `pnpm gate` output; a run with `DATABASE_URL_TEST`
    against local Docker Postgres if available. The real Neon pooler and real Cloud KMS are
    checked at the staging checkpoint (task 23) by the perf job. No screen touched. KIRO_LOG
    note with docs checked, the `@google-cloud/kms` reason, and what is NOT done.
  - _Requirements: 5.10, 6.1–6.7, 6.9, 6.10, 7.2–7.10_

- [ ] 2. Complete the core data model
  - [ ] 2.1 Add the new tables and columns
    - Create `packages/db/src/schema/auth.ts` (`account` with no OAuth tokens, `session`
      with `session_token_hash`, `verification_token`), `review.ts` (`suggestion` and its
      enums, every Writer_Text field `_enc`), `learning.ts` (`writer_profile`,
      `skill_state`), `registry.ts` (`rule`, `genre_pack`, plus `userDataTables()` in
      foreign-key order and `encryptedColumns()`), `budget.ts` (`ai_spend_day`,
      `ai_spend_reservation`), and `meta.ts` (`app_meta`: `key text primary key`,
      `value text not null`, `updated_at`; no user data, no RLS; `inkwise_app` gets
      `SELECT` only). `app_meta` holds the environment marker for the seed guard
      (product-owner note 1).
    - In `identity.ts` add `user.admitted_at` and the `user_waitlist_idx` index; in
      `usage.ts` add `usage_status` value `cancelled` and `provider_ms integer null`.
    - Policies from `rls.ts` on every new user table per the design's policy table.
    - Generate the migration with `pnpm db:generate`; add a custom migration with `FORCE`
      for each new user table and the `REVOKE` lines for `rule`, `genre_pack`, `app_meta`
      (writes) and `writer_profile` (`UPDATE`). Export from `schema/index.ts`.
    - Tests: the isolation property test (1.4) now covers the new tables without changes;
      `migrations.rls.test.ts` passes for them.
    - _Requirements: 5.1, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 5.10, 6.2, 7.1_
  - [ ] 2.2 Add schema catalog tests, the additive-migration check and regenerate the data-model doc
    - Create `packages/db/src/schema/catalog.test.ts`: every User_Data_Table has `user_id`
      and forced RLS; new tables have UUIDv7 ids, `timestamptz` and integer money; the
      Auth.js tables exist; the `genre`, `platform`, `book_id`, `position` and
      `revision.origin` values are kept; the registry and `ai_spend_day` columns exist; no
      `text`/`jsonb` column in a User_Data_Table outside the reviewed allow-list (design
      "Writer_Text column inventory").
    - Create `packages/db/src/migrations.additive.test.ts`: the `0000` SQL hash is pinned,
      and no file in `drizzle/*.sql` contains `DROP COLUMN`, `DROP TABLE` or `RENAME`.
    - Fix `packages/db/src/docs.ts` to print SQL defaults instead of `[object Object]`, run
      `pnpm db:docs`, and add a test that `docs/data-model.md` equals the generator output.
    - _Requirements: 5.1, 5.2, 5.3, 5.5, 5.8, 5.9, 5.10, 5.12, 6.2, 7.1_
  - [ ] 2.3 Add the repositories for the new tables
    - Create `packages/db/src/repo/{books,revisions,suggestions,profiles,skill-states,usage-read}.ts`:
      `books.get`, `revisions.latest(documentId)`, `suggestions.get` /
      `listForRevision(revisionId, cursor)` through the codec, `profiles.latest` /
      `profiles.insert` (`coalesce(max(version), 0) + 1`, one retry on a unique violation),
      `skillStates.list(cursor)` / `upsert`, `usage.list(cursor)` returning only rows whose
      `user_id` equals the signed-in user. Wire them into `repo/index.ts`.
    - Tests next to each file: 50-item pages with a cursor, `null` for a foreign id,
      `usage.list` never returns null-user rows, `writer_profile` has no `UPDATE` grant
      (an `update` as `inkwise_app` fails).
    - _Requirements: 5.4, 5.6, 5.7, 6.7, 6.9, 6.10_
  - [ ] 2.4 Write the property test for profile versions and skill-state uniqueness
    - **Property 22: writer_profile versions increase and never change**
    - File: `packages/db/src/repo/profiles.property.test.ts`. Versions are `1..n` in order,
      earlier rows are byte-identical after later inserts, and `skill_state` keeps one row
      per `(user, rule, genre)` across any upsert sequence.
    - **Validates: Requirements 5.6, 5.7**
  - [ ] 2.5 Enforce that queries live only in the repository
    - Add `no-restricted-imports` for `@inkwise/db/schema` and `drizzle-orm` outside
      `packages/db` to the root ESLint config (`eslint.config.*`).
    - Extend `packages/db/src/repo/scope.test.ts`: fail when `app.system` or `withSystem`
      appears outside `repo/auth.ts`, `repo/budget.ts` and `repo/usage.ts`, and when code
      outside `packages/db/src/repo` imports a schema table. Prove each check by running it
      on a temporary fixture that violates it.
    - _Requirements: 6.8_
  - Evidence: failing-then-passing catalog and isolation output for the new tables;
    regenerated `docs/data-model.md`; `pnpm gate` output; no screen touched; KIRO_LOG note.
  - _Requirements: 5.1–5.10, 5.12, 6.2, 6.7–6.10, 7.1_

- [ ] 3. Add the shared document schema
  - [ ] 3.1 Create the ProseMirror schema, validator and word count
    - Create `packages/core/src/doc/{schema.ts,validate.ts,words.ts,index.ts}` and the
      `./doc` export in `packages/core/package.json`. Nodes and marks as design §8 (TipTap
      camelCase names, `inkwiseOrigin` mark). `validateDocJson` rejects an unknown node or
      mark by name and a link `href` whose scheme is not `http`, `https` or `mailto`.
      `wordCount` uses `Intl.Segmenter` word segments.
    - New dependencies: `prosemirror-model` and `yjs` (exact versions) in
      `packages/core/package.json`, because the editor, sync and seed must share one schema
      and Yjs is the stack's CRDT.
    - Tests: `validate.test.ts` (unknown node, unknown mark, `javascript:` href) and
      `imports.test.ts`, which reads every `doc/` source and fails on any import other than
      `prosemirror-model`, `yjs` and relative paths.
    - _Requirements: 12.1, 12.2, 12.5, 12.6_
  - [ ] 3.2 Write the Yjs converter
    - Check the y-prosemirror XmlFragment format and TipTap Collaboration's default field
      name (Context7) first.
    - Create `packages/core/src/doc/yjs.ts`: `docToYDoc(json, field = "default")` and
      `yDocToDoc(ydoc, field)`.
    - Tests: `yjs.test.ts` with a heading, a nested list, a link and an `inkwiseOrigin` mark.
    - _Requirements: 12.3_
  - [ ] 3.3 Write the property test for the document schema
    - **Property 18: The document schema round-trips through Yjs**
    - File: `packages/core/src/doc/doc.property.test.ts`. Generated valid documents round-
      trip equal; `wordCount` matches across the round trip; our converter's Yjs output
      equals `y-prosemirror`'s on the same document; unknown nodes, marks and bad schemes
      are rejected with the offending name.
    - Dev-only dependency: `y-prosemirror` (exact version) in `packages/core` devDependencies,
      used only in this test (approved).
    - **Validates: Requirements 12.3, 12.4, 12.5, 12.6**
  - Evidence: failing-then-passing tests; `pnpm gate` output; dependency reasons in
    KIRO_LOG; no screen touched.
  - _Requirements: 12.1–12.6_

- [ ] 4. CHECKPOINT A: data layer, isolation, encryption and document schema
  - Run `pnpm gate` and paste the output.
  - Screenshots at 375 px and 1440 px of the home page (the only screen; unchanged).
  - No AI route touched, so no eval. No deploy, sync, jobs or extension change, so no
    staging check.
  - Write the KIRO_LOG entry, including what is NOT done (real Neon pooler and real KMS not
    yet exercised; no auth; no screens).
  - STOP and ask the product owner to review the isolation and encryption test output.

- [ ] 5. Seed the new tables and guard production without `ALTER DATABASE SET`
  - [ ] 5.1 Build the production guard on the `app_meta` marker
    - Product-owner note 1: `neondb_owner` on Neon is not a true superuser, so
      `ALTER DATABASE neondb SET inkwise.env = 'staging'` may fail with permission denied.
      The guard must not depend on it. First check the Neon docs on `neon_superuser`
      privileges and custom parameters and record what they say; the live probe is in
      `scripts/setup-db-roles.sh` (task 17.2) and its result goes into KIRO_LOG at
      CHECKPOINT E. Whatever it shows, the guard below works without it.
    - Create `packages/db/src/seed/guard.ts` with `assertSeedAllowed({ env, url, readMarker })`.
      It refuses with `Seeding production is not allowed` and exit 1, before any write, when:
      `INKWISE_ENV` is `production`; the `app_meta` row `env` is `production`; the host
      equals `INKWISE_PRODUCTION_DB_HOST` (the production Neon endpoint host, set in
      `.envrc` by the product owner, not a secret) or the host or database name contains
      `prod`; or the `app_meta` marker is missing and the target is not local (not
      `localhost`, `127.0.0.1`, `::1`, the CI service host, or PGlite). It also reads
      `current_setting('inkwise.env', true)` as an extra signal when present, never as the
      only one.
    - Change `packages/db/src/seed/cli.ts` to use `DATABASE_URL_MIGRATE`, call the guard
      first, and remove the `SEED_CONFIRM_PRODUCTION` escape hatch.
    - Tests (`guard.test.ts`): refuses when the marker says production; refuses when the
      host matches `INKWISE_PRODUCTION_DB_HOST` and when the host or database name contains
      `prod`; refuses when the marker is missing on a non-local target; refuses when
      `INKWISE_ENV=production`; allows a local target with no marker; allows a target whose
      marker is `staging`; and proves no write happened on refusal (row counts unchanged).
    - _Requirements: 17.5_
  - [ ] 5.2 Seed the new tables with the document schema
    - Extend `packages/db/src/seed/heavy.ts` and `run.ts`: 120 suggestions (20 per status),
      3 `writer_profile` versions, `skill_state` rows for 10 rules across `blog`, `script`
      and `novel_chapter`; every Writer_Text field through the codec; every revision state
      built with `docToYDoc` then `Y.encodeStateAsUpdate`; seeded users have
      `seeded = true`; the delete-then-insert for the heavy user covers the new tables and
      touches no other user.
    - Tests in `packages/db/src/seed/seed.test.ts`: counts after one run; the same counts and
      one heavy user after two runs; another user's rows unchanged; every revision state
      decodes and validates with the Doc_Schema.
    - _Requirements: 12.7, 17.1, 17.2, 17.3, 17.4, 17.6_
  - [ ] 5.3 Prove migrations keep existing rows readable
    - Create `packages/db/src/migrations.upgrade.test.ts`: apply `0000`, insert heavy-user
      rows in the `0000` shape (SQL fixture with encrypted titles and states), apply every
      later migration, then read every row back through `forUser` as `inkwise_app`.
    - _Requirements: 5.11_
  - Evidence: guard tests failing before the guard exists and passing after; seed and upgrade
    test output; `pnpm gate` output; no screen touched; KIRO_LOG note with the Neon docs
    finding.
  - _Requirements: 5.11, 12.7, 17.1–17.6_

- [ ] 6. Finish the rubric, genre packs, rule-id lock and Registry_Sync
  - [ ] 6.1 Extend the rubric schema and loader checks
    - In `packages/core/src/rubric/schema.ts` and `load.ts`: the `{quote}`-only placeholder
      check, errors with the file path and `rules.<index>.<field>`, the retired-rule-in-pack
      check, `max_chars_by_platform` on `GenrePack.limits`, `words_per_minute` for `script`,
      and `Rubric.hash` over `rules.yaml` plus every genre file in name order, with
      `packHash` per pack.
    - Tests in `packages/core/src/rubric/rubric.test.ts`: each new error message, and that
      the grammar prompt version string changes when a pack file changes.
    - _Requirements: 9.4, 9.5, 9.6, 9.8, 10.2, 10.3, 10.4, 10.7_
  - [ ] 6.2 Write the property test for loader error locations
    - **Property 12: The rubric loader reports the precise location of an error**
    - File: `packages/core/src/rubric/load.property.test.ts`.
    - **Validates: Requirements 9.4, 9.5, 9.6, 9.8**
  - [ ] 6.3 Write the property test for the YAML round trip
    - **Property 13: Rubric and genre packs round-trip through YAML**
    - File: `packages/core/src/rubric/yaml.property.test.ts`.
    - **Validates: Requirements 10.8**
  - [ ] 6.4 Add the rule-id lock
    - Create `packages/core/src/rubric/lock.ts` (`updateLock`, `checkLock`, the three error
      messages in design §6), `lock-cli.ts`, the `rubric:lock` script, and
      `rubric/rules.lock.json` for the current rules. `pnpm test:rubric` runs `checkLock`
      on the real files.
    - Tests: `lock.test.ts` for each error message.
    - _Requirements: 9.7_
  - [ ] 6.5 Write the property test for the lock
    - **Property 14: The rule-id lock never loses an id**
    - File: `packages/core/src/rubric/lock.property.test.ts`.
    - **Validates: Requirements 9.7**
  - [ ] 6.6 Write the rubric content and seven genre packs
    - Grow `rubric/rules.yaml` to at least 30 active rules in Inkwise's own words: at least
      2 per category and at least 12 `esl: true` rules covering articles, prepositions,
      tense agreement, subject-verb agreement, countable and uncountable nouns, and question
      word order. Create `rubric/genres/{script,blog,social_post,novel_chapter,short_story,technical,email}.yaml`
      (`social_post` limits 280 / 3,000 / 2,200; `script` words per minute). Run
      `pnpm rubric:lock` and keep `rubric/rules.lock.json` in step.
    - Tests: `packages/core/src/rubric/content.test.ts` on the real files (field shape,
      counts per category, the ESL topics, every pack rule id exists and is active, the
      social and script limits).
    - The product owner reviews every new rule at CHECKPOINT B.
    - _Requirements: 9.1, 9.2, 9.3, 9.9, 10.1, 10.4_
  - [ ] 6.7 Write Registry_Sync
    - Create `packages/db/src/registry-sync.ts` and the `registry:sync` script; it inserts
      with `on conflict (rule_id, content_hash) do nothing` and
      `on conflict (genre, content_hash) do nothing` as the owner role.
      `packages/db/src/migrate.ts` runs it after migrations.
    - Tests: `registry-sync.test.ts` (every rule and pack written; `inkwise_app` cannot write).
    - _Requirements: 10.5_
  - [ ] 6.8 Write the property test for Registry_Sync idempotence
    - **Property 15: Registry sync is idempotent**
    - File: `packages/db/src/registry-sync.property.test.ts`.
    - **Validates: Requirements 10.6**
  - Evidence: failing-then-passing loader, lock and content tests; `pnpm gate` output; the
    rubric hash change means the grammar prompt version changes, so the smoke eval runs at
    CHECKPOINT B; KIRO_LOG note.
  - _Requirements: 9.1–9.9, 10.1–10.8_

- [ ] 7. Finalise the Suggestion contract
  - [ ] 7.1 Make the schemas strict and add the review response and quote hash
    - In `packages/core/src/contracts/suggestion.ts` make every schema `.strict()` and call
      `acceptModelSuggestions` with active rule ids only; create `contracts/review.ts`
      (`ReviewStatus`, `ReviewResponse`, `REVIEW_STATUS_COPY`); export from
      `contracts/index.ts`. Add `quoteHash(dek, quote)` (HKDF-SHA256 then HMAC-SHA256, 64 hex)
      to `packages/core/src/crypto/index.ts`.
    - Tests: `review.test.ts` (status copy), `quote-hash.test.ts` (64 hex, differs per key),
      a retired rule id is dropped.
    - _Requirements: 11.1, 11.2, 11.5, 11.6, 11.8_
  - [ ] 7.2 Write the contract document and its sync test
    - Create `docs/contracts/suggestion.md` (Field, Type, Limits, Meaning tables and one JSON
      example per schema) and `packages/core/src/contracts/doc-sync.test.ts` (field sets
      equal, examples parse).
    - _Requirements: 11.3_
  - [ ] 7.3 Write the property test for grounded suggestions
    - **Property 16: The Suggestion contract keeps only grounded, known-rule suggestions**
    - File: `packages/core/src/contracts/suggestion.property.test.ts` (extends the existing file).
    - **Validates: Requirements 11.5, 11.6, 11.7, 11.8**
  - [ ] 7.4 Write the property test for the JSON round trip
    - **Property 17: A Suggestion round-trips through JSON**
    - File: `packages/core/src/contracts/suggestion.property.test.ts`.
    - **Validates: Requirements 11.4**
  - Evidence: failing-then-passing tests; `pnpm gate` output; KIRO_LOG note.
  - _Requirements: 11.1–11.8_

- [ ] 8. Add the text-free logger and full Sentry message scrubbing
  - [ ] 8.1 Write the logger
    - Create `packages/core/src/observability/logger.ts` (`LogMsg`, `LOG_FIELDS`,
      `createLogger`, the safe-value pattern) and its export. Add the ESLint
      `no-restricted-syntax` rule banning `console.*` with a non-literal first argument in
      `apps/**/src` and `packages/**/src`, except the logger and CLI files.
    - Tests: `logger.test.ts` (an unknown key dropped, a sentence value becomes `[dropped]`).
    - _Requirements: 19.1_
  - [ ] 8.2 Write the property test for the logger
    - **Property 23: The logger drops everything outside the allow-list**
    - File: `packages/core/src/observability/logger.property.test.ts`.
    - **Validates: Requirements 19.1**
  - [ ] 8.3 Replace every exception message in Sentry events
    - Extend `scrubEvent` in `packages/core/src/observability/sentry.ts` to replace each
      `exception.values[].value` with `<type>:<code>`; check that
      `apps/web/src/sentry.server.config.ts`, `sentry.edge.config.ts` and
      `instrumentation-client.ts` all use it, keeping the existing Sentry v11 options.
    - Tests: `sentry.test.ts` (a message containing a draft sentence becomes
      `Error:unknown`; `KeysUnavailableError` becomes `KeysUnavailableError:keys_unavailable`).
    - _Requirements: 19.2_
  - Evidence: failing-then-passing tests; `pnpm gate` output; KIRO_LOG note.
  - _Requirements: 19.1, 19.2_

- [ ] 9. CHECKPOINT B: seed, rubric, contract and logger
  - Run `pnpm gate` and paste the output.
  - Screenshots at 375 px and 1440 px of the home page (unchanged).
  - The rubric hash changed the grammar prompt version: run `pnpm eval grammar-sample --smoke`
    and paste the pass rates and the cost (the cache misses once; say so).
  - No deploy, so no staging check.
  - Ask the product owner to review every new or changed rule in `rubric/rules.yaml` and the
    seven genre packs (Requirement 9.9).
  - Write the KIRO_LOG entry, including what is NOT done.
  - STOP and ask the product owner to try `pnpm seed` locally and review the rubric.

- [ ] 10. Complete the AI gateway
  - [ ] 10.1 Add ordered prompt parts, typed errors, model-offer checks and the timeout signal
    - Check the `@google/genai` 3.6 docs (Context7): `systemInstruction`, `contents` parts,
      `thinkingConfig` levels, `config.abortSignal`.
    - In `packages/ai/src/provider.ts`, `gateway.ts`, `models.ts`, a new `errors.ts` and
      `routes/grammar*.ts`: `PromptPart` kinds and `assertPartOrder` (throws
      `PromptOrderError` before budget or provider calls); `UnsupportedThinkingLevelError`,
      `ModelNotOfferedError` (`userChoice` and no `offeredFor[route]`),
      `ProviderUnavailableError` (`retryable = true`); `AbortSignal.any([caller, timeout])`
      per attempt with a retry only when `left > backoff + 100 ms`; `providerMs` on the
      usage event. `grammarRoute` passes `[system, rubric, genre, target]`; the prompt
      file and its lock hash are unchanged.
    - Tests in `gateway.test.ts` with a fake provider: part order refusal; unknown model;
      unsupported thinking level; a model not offered for the route; 429/5xx retried; a
      provider that never answers returns `ProviderUnavailableError` within timeout plus
      500 ms (fake clock); `blocked` is a status; two invalid outputs give
      `invalid_output`; `providerMs` is recorded.
    - _Requirements: 13.4, 13.5, 13.6, 13.7, 13.8, 13.9, 13.10, 13.11, 13.12, 18.4_
  - [ ] 10.2 Write the incremental JSON item scanner
    - Create `packages/ai/src/stream-json.ts` (`createItemScanner(itemsKey)` with `push` and
      `finish`; tracks strings, escapes and depth; no dependency).
    - Tests: `stream-json.test.ts` (escaped quotes and braces inside strings, nested objects).
    - _Requirements: 13.2_
  - [ ] 10.3 Write the property test for the scanner
    - **Property 19: Streaming JSON parsing equals whole-buffer parsing**
    - File: `packages/ai/src/stream-json.property.test.ts` (arbitrary chunk splits).
    - **Validates: Requirements 13.2**
  - [ ] 10.4 Add streaming and cancellation
    - `GeminiProvider.generateStream` in `packages/ai/src/providers/gemini.ts`
      (`generateContentStream`, latest `usageMetadata`, `blocked` on block reasons);
      `Gateway.stream` in `gateway.ts` per design §9 steps 1–6.
    - Tests: `gateway.stream.test.ts` with a fake provider: items yielded as soon as
      complete; invalid items counted in `dropped`; retry only before the first item;
      cancellation aborts the provider and writes exactly one `cancelled` usage event with
      the tokens so far; every status writes exactly one usage event.
    - _Requirements: 13.2, 13.3, 14.1_
  - [ ] 10.5 Write the property test for cost
    - **Property 20: Cost is non-negative and monotonic in token counts**
    - File: `packages/ai/src/cost.property.test.ts`.
    - **Validates: Requirements 14.5**
  - [ ] 10.6 Enforce provider-SDK and key boundaries
    - Add `no-restricted-imports` for `@google/genai` (and other provider SDKs) outside
      `packages/ai` to the root ESLint config. Extend the client-bundle scan in
      `scripts/audit/` so `pnpm build` fails when a key name (`GEMINI_API_KEY`,
      `AUTH_SECRET`, `AUTH_RESEND_KEY`, `AUTH_GOOGLE_SECRET`) or a key-shaped value appears
      in `apps/web/.next/static`.
    - Tests: each check proven on a temporary violating fixture; usage events carry no
      prompt or response text (`usage-event.test.ts`).
    - _Requirements: 13.1, 13.13, 14.2, 14.3_
  - Evidence: failing-then-passing gateway tests; `pnpm eval grammar-sample --smoke` output
    with cost (the grammar route's part passing changed); `pnpm gate` output; docs checked in
    KIRO_LOG.
  - _Requirements: 13.1–13.13, 14.1–14.3, 14.5, 18.4_

- [ ] 11. Add the Postgres budget store and usage sink
  - [ ] 11.1 Write `PgBudgetStore`
    - Create `packages/db/src/repo/budget.ts` per design §9: release stale reservations,
      upsert counters, lock scope rows in a fixed order, refuse with `BudgetExceededError(scope)`,
      reserve, and an idempotent `release(actual)`. UTC day from `utcDay`.
    - Tests: `budget.test.ts` (refusal at the cap, double release does nothing, a stale
      reservation is released after 10 minutes with a fake clock, a new UTC day starts at
      zero).
    - _Requirements: 15.1, 15.2, 15.3, 15.5, 15.6_
  - [ ] 11.2 Write the property test for the budget invariant
    - **Property 21: The budget store never exceeds a cap under concurrency**
    - File: `packages/db/src/repo/budget.property.test.ts`. Interleaved reservations on
      PGlite; true concurrency over several connections when `DATABASE_URL_TEST` is set
      (CI runs it on real Postgres).
    - **Validates: Requirements 15.2, 15.4, 15.5, 15.6**
  - [ ] 11.3 Write `PgUsageSink`, the retrying writer and the usage summary
    - Create `packages/db/src/repo/usage.ts` (`PgUsageSink.record` in `withSystem('usage')`,
      `usageSummary(env, day)` with cost, calls and cached share per route and model) and
      `packages/ai/src/usage-retry.ts` (`recordWithRetry`: 3 attempts at 50, 200, 800 ms,
      then `Sentry.captureMessage` with route, model and status tags only). Wire it into
      the gateway's `emit` in `gateway.ts`.
    - Tests: a failing sink is retried 3 times, the AI call still returns, the Sentry event
      has only the three tags; `usageSummary` over seeded rows.
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.6, 14.7_
  - [ ] 11.4 Build the gateway composition root
    - Create `apps/web/src/server/ai.ts` (`import "server-only"`): `PgBudgetStore` and
      `PgUsageSink` for `staging` and `production`, `MemoryBudgetStore` with the Postgres
      sink locally; evals keep their in-memory store.
    - Tests: `ai.test.ts` selects the right stores per `INKWISE_ENV`; typecheck proves the
      structural match.
    - _Requirements: 14.4, 15.1, 16.7_
  - Evidence: failing-then-passing budget and usage tests; Property 21 output from CI or
    Docker Postgres; `pnpm gate` output; KIRO_LOG note.
  - _Requirements: 14.1–14.7, 15.1–15.6, 16.7_

- [ ] 12. CHECKPOINT C: gateway, budget and usage
  - Run `pnpm gate` and paste the output.
  - Screenshots at 375 px and 1440 px of the home page (unchanged).
  - Run `pnpm eval grammar-sample --smoke` and paste the pass rates and cost; paste the
    `usageSummary` for the run from the local database.
  - No deploy, so no staging check.
  - Write the KIRO_LOG entry, including what is NOT done (no product route uses `stream()`).
  - STOP and ask the product owner to review the eval result and the usage summary.

- [ ] 13. Write the pure auth decisions and the signup gate
  - [ ] 13.1 Write the redirect, message, rate-limit, email and delete-confirm functions
    - Create `packages/core/src/auth/{next-path.ts,messages.ts,rate-limit.ts,email.ts,confirm.ts,index.ts}`
      and the `./auth` export: `safeNext`, `signInMessage` (the design's copy table),
      `allowedToSend(previousUnexpired, now)`, the `z.email()` check, `canDelete(email, typed)`.
    - Tests: `next-path.test.ts` edge strings (`//host`, `/\host`, `javascript:`, auth
      routes), `messages.test.ts` (every row of the copy table), `email.test.ts`
      (whitespace and malformed addresses).
    - _Requirements: 1.6, 1.7, 1.8, 1.9, 1.10, 1.11, 1.12, 1.14, 2.4, 4.3_
  - [ ] 13.2 Write the property test for safe redirects
    - **Property 1: Safe redirect stays same-origin or falls back to /write**
    - File: `packages/core/src/auth/next-path.property.test.ts`.
    - **Validates: Requirements 1.6, 1.7, 1.8**
  - [ ] 13.3 Write the property test for the magic-link rate limit
    - **Property 2: Magic-link rate limit never exceeds five per fifteen minutes**
    - File: `packages/core/src/auth/rate-limit.property.test.ts`.
    - **Validates: Requirements 1.14**
  - [ ] 13.4 Write the property test for delete confirmation
    - **Property 3: Delete-confirmation predicate matches only the exact email**
    - File: `packages/core/src/auth/confirm.property.test.ts`.
    - **Validates: Requirements 4.3**
  - [ ] 13.5 Write the signup gate decisions and config
    - Create `packages/core/src/signup/{gate.ts,config.ts,index.ts}` and the `./signup`
      export: `decideFirstSignIn`, `decideAdmission`, `readGateConfig` (default 200, startup
      failure on a non-integer, lower-cased `SIGNUP_ALLOWLIST`).
    - Tests: `config.test.ts` (unset, `0`, `abc`, negative), `gate.test.ts` examples.
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.7, 3.8_
  - [ ] 13.6 Write the property test for the gate decision
    - **Property 7: The signup gate decides admission by the counting rule**
    - File: `packages/core/src/signup/gate.property.test.ts`. The Data_Key and workspace
      part of this property is checked against the adapter in task 14.2.
    - **Validates: Requirements 3.2, 3.3, 3.4, 3.11**
  - [ ] 13.7 Write the model-based property test for the cap invariant
    - **Property 8: The cap invariant holds and admission follows join order**
    - File: `packages/core/src/signup/gate.model.property.test.ts` (fast-check model-based
      commands: sign-in, raise cap, lower cap, allowlist add).
    - **Validates: Requirements 3.7, 3.8, 3.10**
  - Evidence: failing-then-passing tests; `pnpm gate` output; KIRO_LOG note.
  - _Requirements: 1.6–1.14, 2.4, 3.1–3.4, 3.7, 3.8, 3.10, 4.3_

- [ ] 14. Write the auth repository and account deletion
  - [ ] 14.1 Write `repo/auth.ts`
    - Create `packages/db/src/repo/auth.ts`, all in `withSystem('auth')`: `createUser` (wrap
      the DEK before the transaction; `pg_advisory_xact_lock(hashtext('inkwise.signup_gate'))`;
      count; insert `user`, `user_key` with `key_version`, `Personal` workspace in one
      transaction), `getUser`, `getUserByEmail`, `getUserByAccount`, `updateUser`,
      `linkAccount` (no OAuth tokens), `createSession` / `getSessionAndUser` /
      `updateSession` / `deleteSession` on `sha256(token)`, `createVerificationToken` (5
      unexpired tokens per lower-cased identifier → `MagicLinkRateLimited`, nothing
      written), `useVerificationToken` (delete and return), `admitIfRoom(userId)` and
      `waitlistPosition(userId)`.
    - Tests: `auth.test.ts` (hashed session lookup, expired session is `null`, single-use
      token, rate-limit backstop, a KMS failure during wrap creates nothing).
    - _Requirements: 1.2, 1.4, 1.14, 3.2, 3.3, 3.4, 3.6, 3.7, 3.8, 3.11, 7.9_
  - [ ] 14.2 Test the adapter flows on Postgres
    - Create `packages/db/src/repo/auth.integration.test.ts`: parallel first sign-ins racing
      for the last place admit exactly one (real concurrency with `DATABASE_URL_TEST`);
      Google `linkAccount` after a magic-link user leaves one `user` row with two methods;
      every new user, admitted or waitlisted, has a `user_key` row and a `Personal`
      workspace; a re-sign-in after deletion gets a new id and a new DEK.
    - _Requirements: 1.5, 3.9, 3.11, 4.10_
  - [ ] 14.3 Write `account.summary` and `account.deleteEverything`
    - Create `packages/db/src/repo/account.ts`: delete `user_key` first, null
      `usage_event.user_id`, delete every other table from `userDataTables()` leaves first,
      then `user`, in one `forUser` transaction; return per-table counts.
    - Tests: `account.test.ts` asserts the statement order with a recording connection
      wrapper and that the test enumerating every User_Data_Table finds zero rows of the
      deleted user.
    - _Requirements: 4.1, 4.4, 4.5, 4.7_
  - [ ] 14.4 Write the property test for complete deletion
    - **Property 4: Deleting an account removes all of its rows and none of another's**
    - File: `packages/db/src/repo/account.property.test.ts`.
    - **Validates: Requirements 4.4, 4.5, 4.7**
  - [ ] 14.5 Write the property test for failed deletion
    - **Property 5: A failed deletion changes nothing**
    - File: `packages/db/src/repo/account.rollback.property.test.ts` (fail at every step index).
    - **Validates: Requirements 4.8**
  - Evidence: failing-then-passing tests including the race; `pnpm gate` output; KIRO_LOG note.
  - _Requirements: 1.2, 1.4, 1.5, 1.14, 3.2–3.11, 4.1, 4.4–4.10, 7.9_

- [ ] 15. Wire Auth.js into the web app
  - [ ] 15.1 Configure Auth.js with the custom adapter and Google
    - Check the Auth.js v5 docs (Context7 and authjs.dev): adapter interface, database
      sessions, `trustHost`, Google `allowDangerousEmailAccountLinking`, the `signIn`
      callback, cookie names.
    - New dependency: `next-auth@5` pinned to an exact beta version in
      `apps/web/package.json`, because the stack fixes Auth.js for auth and v5 is the
      App Router release.
    - Create `apps/web/src/server/auth/{config.ts,adapter.ts,google.ts}` and
      `apps/web/src/app/api/auth/[...nextauth]/route.ts`.
    - Tests: `google.test.ts` (verified, unverified, missing, non-Google), `config.test.ts`
      (the linking flag and the callbacks are wired), `cookies.test.ts` (the `Set-Cookie`
      header has `HttpOnly`, `SameSite=Lax`, and `Secure` outside local).
    - _Requirements: 1.1, 1.2, 1.5, 2.5_
  - [ ] 15.2 Send magic links through Resend with a test mail sink
    - Create `apps/web/src/server/auth/email.ts` (`sendMagicLink`: Resend REST with
      `Idempotency-Key: magic-link/<sha256(token)>`, one retry on 429 or 5xx, then throw;
      logs only the HTTP status) and the `sink` transport writing
      `apps/web/e2e/.mail/<sha256(email)>.json`, refused at startup unless `INKWISE_ENV` is
      `local` or `test`. Wire the Resend provider (`maxAge: 15 * 60`) in `config.ts`. Add
      `apps/web/e2e/.mail/` to `.gitignore`.
    - Tests: `email.test.ts` against a local HTTP stub of Resend (success, 500 then 200,
      500 twice throws, the idempotency key repeats on retry), and the sink refusal.
    - _Requirements: 1.3, 1.11_
  - [ ] 15.3 Write the viewer guards and the error mapper
    - Create `apps/web/src/server/auth/{guard.ts,rate-limit.ts}` and
      `apps/web/src/server/errors.ts`: `resolveViewer` (`anon | expired | waitlisted | admitted`,
      calling `admitIfRoom` for waitlisted users), `requireViewer`, `withViewer` (401
      `session_expired`, 403 `waitlisted`), and `KeysUnavailableError` → 503
      `keys_unavailable`.
    - Tests: `guard.test.ts` for each viewer state and the JSON bodies; `errors.test.ts`.
    - _Requirements: 2.3, 3.5, 3.7, 3.8, 7.9_
  - Evidence: failing-then-passing tests; `pnpm gate` output; docs checked and the
    `next-auth` reason in KIRO_LOG.
  - _Requirements: 1.1–1.5, 1.11, 2.3, 2.5, 3.5, 3.7, 3.8, 7.9_

- [ ] 16. CHECKPOINT D: auth core
  - Run `pnpm gate` and paste the output.
  - Screenshots at 375 px and 1440 px of the home page (unchanged).
  - No AI route touched since CHECKPOINT C, so no eval. No deploy, so no staging check.
  - Write the KIRO_LOG entry, including what is NOT done (no sign-in screens yet).
  - STOP and ask the product owner to review the auth tests, especially the signup-gate race
    and the Google linking rule.

- [ ] 17. Prepare the databases and secrets, then STOP for the product owner's one-time steps
  - [ ] 17.1 Add the new secrets and grants to the bootstrap script
    - Read `scripts/gcp-bootstrap.sh` first. Add `database-url-migrate` and
      `signup-allowlist` to `external`; generate `kms-key-name`; change grants
      (`database-url` to web, sync and jobs only; `database-url-migrate` to migrate only;
      `kms-key-name` to web, sync, jobs and migrate; `signup-allowlist` to web; on staging
      only, `roles/cloudkms.cryptoKeyEncrypterDecrypter` on `staging-dek-wrap` for the
      migrate SA). Keep `source scripts/lib/guard-gcloud.sh` first and keep the
      `sentry-auth-token` secret, its build-SA grant and the `sentry-dsn` grants unchanged.
    - Tests: `scripts/gcp-bootstrap.test.ts` runs the script with a fake `gcloud` on `PATH`
      that records calls, and asserts the guard runs before any gcloud call, the new
      secrets and grants appear, and every Sentry line is present and unchanged (compared
      with the committed version via `git show HEAD:scripts/gcp-bootstrap.sh`).
    - _Requirements: 20.5, 20.6_
  - [ ] 17.2 Write `scripts/setup-db-roles.sh` and update `.env.example`
    - Modes `staging` and `local`. Starts with `source scripts/lib/guard-gcloud.sh` for the
      staging target; reads URLs with `read -rs`; never prints a password. It creates the
      `inkwise_app` role with SQL (or `ALTER ROLE ... LOGIN PASSWORD` when it exists),
      writes the `app_meta` env marker as the owner
      (`insert into app_meta (key, value) values ('env', '<env>') on conflict (key) do update ...`),
      and probes `ALTER DATABASE <db> SET inkwise.env = '<env>'` inside a block that
      catches `insufficient_privilege`, printing `inkwise.env probe: accepted` or
      `inkwise.env probe: refused (guard uses app_meta)` and continuing either way. In
      `staging` mode it adds the two Secret Manager versions with
      `CLOUDSDK_CONFIG="$HOME/.config/gcloud-inkwise"`. In `local` mode it runs migrations
      and prints the two `.env.local` lines for the product owner to paste. Add every
      variable in the design's secrets table to `.env.example` with no values, plus
      `INKWISE_PRODUCTION_DB_HOST`.
    - Tests: `scripts/setup-db-roles.test.ts` with fake `psql` and `gcloud` on `PATH`: the
      guard runs first; no password appears in stdout or stderr; a refused `ALTER DATABASE`
      does not stop the script and the marker is still written; the marker value matches
      the mode.
    - _Requirements: 6.3, 17.5, 20.5, 20.6_
  - [ ] 17.3 STOP: the product owner runs the one-time steps
    - Ask the product owner to run, in this order (design §14, corrected for note 1):
      - A. `scripts/gcp-bootstrap.sh staging`.
      - B. `scripts/setup-db-roles.sh staging` with the Neon `staging` branch's direct owner
        URL. This replaces the manual `ALTER DATABASE neondb SET inkwise.env` line in design
        §14B: the script writes the `app_meta` marker and only probes `ALTER DATABASE`, so
        no step can fail on Neon's permissions. Check the role with
        `select rolname, rolbypassrls, rolsuper from pg_roles where rolname = 'inkwise_app'`
        (expect `f`, `f`) and report the probe line.
      - C. Confirm the script added versions of `staging-database-url` (app role, pooled
        host) and `staging-database-url-migrate` (owner, direct host).
      - D. Add versions of `staging-google-oauth-id`, `staging-google-oauth-secret` and
        `staging-resend-api-key` if bootstrap lists them as empty.
      - F. `scripts/setup-db-roles.sh local`, then paste the two printed lines into
        `.env.local`, and set `INKWISE_PRODUCTION_DB_HOST` in `.envrc`.
      - Step E (deploy and register the Google redirect URI) happens at CHECKPOINT F.
    - Every gcloud command uses `CLOUDSDK_CONFIG="$HOME/.config/gcloud-inkwise"`; check
      `gcloud config get account` and `gcloud config get project` against `.envrc` first.
      The agent never handles passwords or edits `.env.local`.
    - Wait for the product owner to confirm each step and record the probe result.
  - Evidence: script tests failing before the change and passing after, including the Sentry
    unchanged check; `pnpm gate` output; KIRO_LOG note with the probe result once reported.
  - _Requirements: 6.3, 17.5, 20.5, 20.6_

- [ ] 18. Add the proxy and the sign-in and waitlist screens
  - [ ] 18.1 Write `apps/web/src/proxy.ts`
    - Check the Next.js 16 `proxy` docs (Context7): file name, Node.js runtime, `config.matcher`.
    - Matcher excludes `/`, `/sign-in`, `/sign-in/check-email`, `/account-deleted`,
      `/api/*`, `/_next/static`, `/_next/image`, `/favicon.ico`, `/robots.txt`,
      `/manifest.webmanifest` and other static files, so static asset requests never trigger
      a session lookup (product-owner note 3). Anon → `/sign-in?next=<path+query>`;
      expired → `/sign-in?reason=expired&next=...`; waitlisted → rewrite to `/waitlist`;
      admitted → continue.
    - Tests: `proxy.test.ts` uses `unstable_doesMiddlewareMatch` (or the documented matcher
      test helper for Next.js 16) to assert `/favicon.ico`, `/robots.txt`,
      `/manifest.webmanifest`, `/_next/static/x.js` and `/_next/image?url=x` do not match
      and `/write`, `/settings/account` do; a counting fake session store shows zero lookups
      for asset paths; each viewer state's redirect or rewrite.
    - _Requirements: 2.2, 2.4, 3.5_
  - [ ] 18.2 Build `/sign-in` and `/sign-in/check-email`
    - No design in `docs/design/screens/`: built from `docs/design/tokens.css` and
      `components.md` (buttons §16) and flagged at CHECKPOINT E.
    - Create `apps/web/src/app/(auth)/sign-in/page.tsx`, `(auth)/sign-in/check-email/page.tsx`
      and `apps/web/src/components/sign-in-form/` (server actions for Google and email,
      `useFormStatus` loading state with the label kept and both buttons disabled; the
      email action validates, checks the rate limit, then calls `signIn("resend", ...)`;
      messages from `signInMessage`).
    - Tests: `sign-in-form.test.tsx` (invalid email message and no send, rate-limited
      message, loading state disables both buttons) and an e2e check that
      `/sign-in?error=Verification` shows the expired-link copy.
    - _Requirements: 1.1, 1.3, 1.9, 1.10, 1.11, 1.12, 1.13, 1.14, 2.4, 8.7_
  - [ ] 18.3 Build `/waitlist` and sign out
    - No design: built from tokens and flagged. Create `apps/web/src/app/(app)/waitlist/page.tsx`
      (email, "You're number N on the waitlist.", "Sign out") and the sign-out server action
      in `apps/web/src/server/auth/sign-out.ts`.
    - Tests: `waitlist.test.tsx` (position shown); a test that sign out deletes the session
      row and redirects to `/sign-in`.
    - _Requirements: 2.1, 3.5, 3.6, 8.7_
  - Evidence: failing-then-passing tests; `pnpm gate` output; screenshots of `/sign-in`,
    `/sign-in/check-email` and `/waitlist` at 375 px and 1440 px, flagged "no design, built
    from tokens", with differences from components.md listed; KIRO_LOG note.
  - _Requirements: 1.1, 1.3, 1.9–1.14, 2.1, 2.2, 2.4, 3.5, 3.6, 8.7_

- [ ] 19. Build `/write` and the account screens
  - [ ] 19.1 Build `/write` and `GET /api/documents`
    - No design in `docs/design/screens/` for this minimal list (`library-*.png` is spec 02's
      designed library): built from tokens and components.md §5 and §14, and flagged.
    - Create `apps/web/src/app/(app)/write/{page.tsx,loading.tsx,error.tsx}`,
      `apps/web/src/components/document-list/`, `apps/web/src/app/api/documents/route.ts`
      (wrapped in `withViewer`), and `packages/core/src/contracts/api.ts` (request and
      response schemas). `/write` emits `Server-Timing: app;dur=...`. Next page is a link
      with the cursor in the URL. The error state shows the keys-unavailable copy for
      `keys_unavailable`.
    - Tests: `document-list.test.tsx` (rows, empty state "Your first draft starts here");
      `route.test.ts` (401 `session_expired`, 403 `waitlisted`, 503 `keys_unavailable`, 200
      shape); an e2e check that reload and back keep the cursor page.
    - _Requirements: 6.7, 7.9, 8.1, 8.2, 8.3, 8.4, 8.5, 8.7, 18.1_
  - [ ] 19.2 Build the account, delete and account-deleted screens and `POST /api/account/delete`
    - No design: built from tokens and flagged. Create
      `apps/web/src/app/(app)/settings/account/page.tsx`,
      `(app)/settings/account/delete/page.tsx`, `(public)/account-deleted/page.tsx`,
      `apps/web/src/components/delete-account-form/`, and
      `apps/web/src/app/api/account/delete/route.ts` (403 `forbidden` for another user id
      before any database call, 400 `confirm_mismatch`, 500 `delete_failed`, clears the
      session cookie on success).
    - Tests: `delete-account-form.test.tsx` (button disabled until `canDelete`, loading
      state ignores further presses, failure copy); `route.test.ts` for each status.
    - _Requirements: 4.1, 4.2, 4.3, 4.6, 4.8, 4.9, 4.11, 8.7_
  - [ ] 19.3 Add per-screen Playwright checks
    - Extend `apps/web/e2e/` with `screens.spec.ts`: every screen in Requirement 8.6 at
      375 px and 1440 px with `scrollWidth <= innerWidth`, 44 px hit targets, a visible
      focus outline, and token colours; `/write` loading, empty and error states;
      `GET /api/documents` without a cookie returns 401 `session_expired`.
    - _Requirements: 2.3, 8.2, 8.3, 8.4, 8.6, 8.7_
  - Evidence: failing-then-passing tests; `pnpm gate` output; screenshots of `/write` (list,
    loading, empty, error), `/settings/account`, `/settings/account/delete` and
    `/account-deleted` at 375 px and 1440 px, flagged "no design, built from tokens", with
    differences listed; KIRO_LOG note.
  - _Requirements: 2.3, 4.1–4.3, 4.6, 4.8, 4.9, 4.11, 6.7, 7.9, 8.1–8.7, 18.1_

- [ ] 20. CHECKPOINT E: screens running locally
  - Run `pnpm gate` and paste the output.
  - Screenshots at 375 px and 1440 px of every screen in Requirement 8.6, each flagged "no
    design, built from tokens", with differences from components.md listed.
  - No AI route touched since CHECKPOINT C, so no eval. No deploy yet.
  - Write the KIRO_LOG entry, including the `inkwise.env` probe result from task 17.3 and
    what is NOT done.
  - STOP and ask the product owner to sign in locally with the mail sink, see `/write`,
    join the waitlist with a low `SIGNUP_CAP`, and delete an account.

- [ ] 21. Deploy to staging and run the gate on real Postgres in CI
  - [ ] 21.1 Write the performance and pooler check job
    - Create `scripts/perf/staging-check.ts`: 20 runs each of `documents.list` (50 titles)
      and `revisions.latest` + decrypt for the seeded 10,000-word document, printing p50 and
      p95; a temporary 10-minute heavy-user session (seeded users only, refused otherwise)
      to time `GET $WEB/write` from `Server-Timing`, then deleted; the gateway overhead
      query; and a pooler check that runs 50 `forUser` transactions on the pooled
      `DATABASE_URL` and asserts each following plain transaction sees no `app.user_id`
      and zero rows from a user table. Exit 1 on any failure.
    - Tests: `staging-check.test.ts` on PGlite for the percentile maths, the seeded-user
      refusal and the pooler assertion.
    - _Requirements: 6.1, 18.1, 18.2, 18.3, 18.4_
  - [ ] 21.2 Update the deploy script, Cloud Build and the migrate image
    - Check the Cloud Run docs (Context7): `run deploy --set-secrets`, jobs `deploy` /
      `execute`, `services update --update-env-vars`, the `^@^` delimiter syntax.
    - Read `scripts/deploy-staging.sh`, `cloudbuild.yaml` and
      `infra/docker/migrate.Dockerfile` first. Apply design §13: required-secret pre-flight
      naming the missing one; the migrate job with `DATABASE_URL_MIGRATE` running migrations
      then Registry_Sync; web secrets and env vars (`^@^` delimiter for `AUTH_EMAIL_FROM`);
      `AUTH_URL` pinning and the printed Google redirect URI; sync and jobs with
      `DATABASE_URL` and `KMS_KEY_NAME`; `--seed` and `--perf` flags running
      `inkwise-seed-staging` and `inkwise-perf-staging`; smoke checks for `/sign-in` 200 and
      `/api/documents` 401. Add `rubric/` to the migrate image, and `dist/seed.js` and
      `dist/perf.js` entry points (`packages/db/package.json` build scripts). Every startup
      calls `assertRuntimeRole` and `assertKeyWrapperAllowed`.
    - Keep intact (product-owner note 2): `_NEXT_PUBLIC_SENTRY_DSN`, `_ENV`, `SENTRY_RELEASE=$TAG`,
      every `$ENV-sentry-dsn` use, and the `cloudbuild.yaml` Sentry build args and comment block.
    - Tests: `scripts/deploy-staging.test.ts` with a fake `gcloud` and `curl` on `PATH`: the
      guard runs first; a missing required secret stops the script and names it; the
      migrate job gets only `DATABASE_URL_MIGRATE`; web never gets `DATABASE_URL_MIGRATE`;
      and every Sentry line in both files is present and unchanged against
      `git show HEAD:<file>`.
    - _Requirements: 7.6, 7.7, 17.5, 20.3, 20.5, 20.6_
  - [ ] 21.3 Run the gate against Postgres in CI
    - Edit `.github/workflows/ci.yml`: `pgvector/pgvector:pg17` service with a health check;
      `scripts/ci/db-setup.sh` (migrate as `postgres`, `ALTER ROLE inkwise_app LOGIN PASSWORD 'ci-only'`,
      `pnpm registry:sync`); the CI environment column of the design's table;
      `AUTH_SECRET` and `LOCAL_KEK_BASE64` from `openssl rand`, masked; `fetch-depth: 1`.
    - Tests: `scripts/ci/ci-workflow.test.ts` parses the workflow and asserts the service,
      the setup step before `pnpm gate`, `DATABASE_URL_TEST` set, and no secret value
      committed.
    - _Requirements: 20.1, 20.2_
  - Evidence: script and workflow tests failing before and passing after, including the
    Sentry unchanged check; `pnpm gate` output; KIRO_LOG note with the Cloud Run docs checked.
  - _Requirements: 6.1, 7.6, 7.7, 17.5, 18.1–18.4, 20.1–20.3, 20.5, 20.6_

- [ ] 22. Prove no Writer_Text leaks
  - [ ] 22.1 Write the property test for the canary
    - **Property 24: No canary Writer_Text reaches logs or Sentry**
    - Files: `apps/web/src/server/canary.property.test.ts` and
      `packages/core/src/observability/canary.property.test.ts`. A generated canary fills
      every Writer_Text field across sign-in, waitlist, document list, account deletion,
      every gateway status, a decryption failure and the seed; captured log lines and
      scrubbed Sentry events never contain it.
    - **Validates: Requirements 19.2, 19.3**
  - [ ] 22.2 Check analytics and the client bundle for personal data
    - Add `apps/web/src/no-analytics.test.ts` (no dependency from a known analytics list in
      `apps/web/package.json`) and extend the bundle scan in `scripts/audit/` with the email
      pattern (only `hello@mail.inkwise.io` allowed).
    - _Requirements: 19.4_
  - Evidence: failing-then-passing tests (the canary test fails with a deliberately leaking
    fixture logger); `pnpm gate` output; KIRO_LOG note.
  - _Requirements: 19.2, 19.3, 19.4_

- [ ] 23. CHECKPOINT F: staging
  - Ask the product owner before deploying. Then run `scripts/deploy-staging.sh` (the guard
    pins `CLOUDSDK_CONFIG` and checks account and project) and paste its output.
  - STOP for one-time step E: the product owner registers the printed
    `https://<web url>/api/auth/callback/google` in the OAuth client. Then run
    `scripts/deploy-staging.sh --seed` (seeds through real Cloud KMS) and
    `scripts/deploy-staging.sh --perf`, and paste the p95 numbers against Requirement 18
    and the pooler check result.
  - Staging check: sign in with Google and with a magic link, see `/write`, sign out, delete
    the account; `/api/healthz` and `/` respond. Screenshots at 375 px and 1440 px.
  - Run `pnpm gate` and paste the output. Run `pnpm eval grammar-sample --smoke` and paste
    the cost.
  - Write the KIRO_LOG entry, including what is NOT done.
  - STOP and ask the product owner to try staging.
  - _Requirements: 7.6, 18.1–18.4, 20.3, 20.4_

- [ ] 24. Playwright end-to-end journeys
  - [ ] 24.1 Write the main user journey
    - Create `apps/web/e2e/journey.spec.ts`: sign up with a magic link read from the mail
      sink, land on `/write` with the empty state, sign out, sign in again, delete the
      account, and confirm through a test-only owner query that the person's rows are gone.
      Runs at 375 px and 1440 px.
    - _Requirements: 21.1, 21.3, 1.3, 1.4, 1.7, 2.1, 4.6, 4.7, 8.3_
  - [ ] 24.2 Write the waitlist journey
    - Create `apps/web/e2e/waitlist.spec.ts` and a Playwright project with `SIGNUP_CAP=3` in
      `apps/web/playwright.config.ts`: sign in past the cap, see `/waitlist` with the
      position, raise the cap, reload, see `/write`. Runs at 375 px and 1440 px.
    - _Requirements: 21.2, 21.3, 3.3, 3.5, 3.6, 3.7_
  - Evidence: both journeys failing before the last missing piece and passing after;
    `pnpm gate` output (e2e included); screenshots from the journeys at 375 px and 1440 px;
    KIRO_LOG note.
  - _Requirements: 21.1, 21.2, 21.3_

- [ ] 25. Close the spec
  - Load and follow the `spec-close` skill: run `pnpm eval grammar-sample` in full 3 times
    (recall ≥ 90% mean of 3 runs, injection 100% on every run) and paste the numbers and
    cost; final `pnpm gate` output; run the strict-review and privacy-audit agents and
    paste their findings and how each was resolved; write the spec summary with what is NOT
    done; add steering lessons; update `docs/roadmap.md` (spec 01 done), `docs/kiro-usage.md`
    and `docs/KIRO_LOG.md`.
  - STOP and ask the product owner to accept the spec.
  - _Requirements: 16.1–16.7, 20.2_

## Notes

- No task is optional. Every property in design.md has its own required property-test
  sub-task: Properties 1–3 (13.2–13.4), 4–5 (14.4–14.5), 6 (1.4), 7–8 (13.6–13.7),
  9–10 (1.5–1.6), 11 (1.7), 12–14 (6.2, 6.3, 6.5), 15 (6.8), 16–17 (7.3–7.4), 18 (3.3),
  19 (10.3), 20 (10.5), 21 (11.2), 22 (2.4), 23 (8.2), 24 (22.1).
- Product-owner note 1 (Neon custom GUC) is handled in tasks 2.1 (`app_meta`), 5.1 (guard
  and tests), 17.2 (probe and marker) and 17.3 (corrected one-time steps). Note 2 (Sentry
  wiring) is in tasks 8.3, 17.1, 21.2 and the rules above. Note 3 (proxy matcher) is in 18.1.
- Dependencies added: `@google-cloud/kms` (1.2), `prosemirror-model` and `yjs` (3.1),
  `y-prosemirror` dev-only (3.3), `next-auth@5` pinned (15.1). Each reason is recorded in
  KIRO_LOG.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["1.3"] },
    { "id": 2, "tasks": ["1.4", "1.5", "1.6", "1.7"] },
    { "id": 3, "tasks": ["2.1", "3.1"] },
    { "id": 4, "tasks": ["2.2", "2.3", "3.2"] },
    { "id": 5, "tasks": ["2.4", "2.5", "3.3"] },
    { "id": 6, "tasks": ["4"] },
    { "id": 7, "tasks": ["5.1", "6.1", "7.1", "8.1"] },
    { "id": 8, "tasks": ["5.2", "6.2", "6.3", "6.4", "7.2", "8.2"] },
    { "id": 9, "tasks": ["5.3", "6.5", "6.6", "7.3", "8.3"] },
    { "id": 10, "tasks": ["6.7", "7.4"] },
    { "id": 11, "tasks": ["6.8"] },
    { "id": 12, "tasks": ["9"] },
    { "id": 13, "tasks": ["10.1", "10.2"] },
    { "id": 14, "tasks": ["10.3", "10.4", "10.5"] },
    { "id": 15, "tasks": ["10.6", "11.1"] },
    { "id": 16, "tasks": ["11.2", "11.3"] },
    { "id": 17, "tasks": ["11.4"] },
    { "id": 18, "tasks": ["12"] },
    { "id": 19, "tasks": ["13.1", "13.5"] },
    { "id": 20, "tasks": ["13.2", "13.3", "13.4", "13.6", "13.7"] },
    { "id": 21, "tasks": ["14.1"] },
    { "id": 22, "tasks": ["14.2", "14.3"] },
    { "id": 23, "tasks": ["14.4", "14.5", "15.1"] },
    { "id": 24, "tasks": ["15.2", "15.3"] },
    { "id": 25, "tasks": ["16"] },
    { "id": 26, "tasks": ["17.1", "17.2"] },
    { "id": 27, "tasks": ["17.3"] },
    { "id": 28, "tasks": ["18.1"] },
    { "id": 29, "tasks": ["18.2", "18.3"] },
    { "id": 30, "tasks": ["19.1", "19.2"] },
    { "id": 31, "tasks": ["19.3"] },
    { "id": 32, "tasks": ["20"] },
    { "id": 33, "tasks": ["21.1"] },
    { "id": 34, "tasks": ["21.2", "21.3", "22.1", "22.2"] },
    { "id": 35, "tasks": ["23"] },
    { "id": 36, "tasks": ["24.1", "24.2"] },
    { "id": 37, "tasks": ["25"] }
  ]
}
```
