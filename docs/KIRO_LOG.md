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

## 2026-12-04 · Spec 01 Foundation · Checkpoint A cleanups and task 5.1 (seed production guard)

### Checkpoint A cleanups (product owner)

- **Isolation evidence mode.** `packages/db/src/repo/isolation.property.test.ts` now reads
  `information_schema.columns` after migrating. With `INKWISE_ISOLATION_MIGRATIONS=<n>` it checks only
  the schema's user tables that exist (and only their existing columns), and skips a repository probe
  whose tables are missing or lack a declared column. A new first test asserts the checked tables equal
  the database's `user_id` tables; with all migrations it also asserts they equal every Drizzle table
  with `user_id`, at full shape, so normal mode can't skip a table. With n=1 the property fails on a
  real leak: `user: raw select leaked rows` (B's `user` row returned to A as `inkwise_app`).
- **LocalKeyWrapper AAD** is now `user_key|<userId>`, the same as `KmsKeyWrapper` and design §2. New test
  opens a locally wrapped key by hand with exactly that AAD (fails on the old AAD). Data seeded locally
  before this change no longer unwraps: reseed (`pnpm seed`).
- Steering: `db.md` names `packages/db/src/repo/isolation.property.test.ts`; `editor-sync.md` notes the
  TipTap v3 extra attributes the Doc_Schema rejects.
- Product-owner decisions recorded: plaintext allow-list columns approved; migrations 0001–0004,
  `{ cursor, limit }`, `documents.get` returning `deletedAt`, and the NOT NULL / check constraints
  accepted; the year < 100 cursor and `mailto://` quirks stay.

### 5.1 Seed production guard

- Docs checked: [Neon, Manage roles: the neon_superuser role](https://neon.com/docs/manage/roles). The
  project owner role (`neondb_owner`) is a member of `neon_superuser`, a NOLOGIN role with CREATEDB,
  CREATEROLE, BYPASSRLS, REPLICATION and predefined roles such as `pg_read_all_data` /
  `pg_write_all_data`; Neon says you can't connect as a real Postgres superuser. The page says nothing
  about custom (`inkwise.env`) parameters. [Postgres ALTER DATABASE](https://www.postgresql.org/docs/current/sql-alterdatabase.html):
  the database owner may set session defaults, but some variables can only be set by a superuser, which
  is the open question for a placeholder parameter. Unresolved until the live probe in
  `scripts/setup-db-roles.sh` (task 17.2), recorded at CHECKPOINT E. The guard does not depend on it.
- `packages/db/src/seed/guard.ts`: `assertSeedAllowed({ env, url, readMarker })` and `readSeedMarker`.
  Refuses (`Seeding production is not allowed`, plus a reason that names no host, database or
  credential) on `INKWISE_ENV=production`; host = `INKWISE_PRODUCTION_DB_HOST`; host or database name
  containing `prod` (including a libpq `?host=` override); `app_meta` env marker production;
  `current_setting('inkwise.env', true)` production (extra signal only); marker missing on a non-local
  target (local = localhost, 127.0.0.1, ::1, Unix socket, `pglite:`, and `postgres` when `CI=true`).
  Env and URL checks run before the database is read.
- `packages/db/src/seed/command.ts` (`runSeed`, testable) and `cli.ts`: `DATABASE_URL_MIGRATE` only (exits
  `DATABASE_URL_MIGRATE is not set`), guard first, then `selectKeyWrapper(env)` (KMS when `KMS_KEY_NAME`
  is set; local key refused on staging/production), `SEED_CONFIRM_PRODUCTION` removed. Other errors are
  printed with the URL and password scrubbed.
- Tests: `packages/db/src/seed/guard.test.ts` (12) through `runSeed` on PGlite: every refusal case checks
  exit 1, the message, that the output holds no URL, host or password, and that row counts of every
  table are unchanged. With the guard body disabled, 8 of 12 fail (the seed wrote rows).
- No new dependency.

### What is NOT done

- `INKWISE_PRODUCTION_DB_HOST` is not in `.envrc` yet (the product owner sets it).
- Nothing writes the `app_meta` env marker yet: `scripts/setup-db-roles.sh` (task 17.2) must write
  `staging` on the staging branch, or the staging seed is refused (marker missing, non-local host).
- Seed callers outside this task: `package.json` `seed` (works; now needs `DATABASE_URL_MIGRATE`), README
  `pnpm seed`. CI does not seed. `scripts/deploy-staging.sh`, `cloudbuild.yaml` and
  `scripts/gcp-bootstrap.sh` have no seed callers today; the `inkwise-seed-staging` job (task 21) must
  pass `DATABASE_URL_MIGRATE` and `KMS_KEY_NAME`.
- Task 5.2 (seeding the new tables, Yjs states) not started.
- `pnpm gate` (build, e2e) not run for this task; typecheck, lint and test were.

## 2026-12-04 · Spec 01 Foundation · Task 6.6 (rubric content and seven genre packs)

Resumed after a network failure in the previous run; its content was reviewed and kept.

- `rubric/rules.yaml`: 34 active rules (idea 3, specificity 3, repetition 3, reader 3,
  readability 3, correctness 19), 20 `esl: true`. The 6 Session 0 ids are unchanged. Fixes in
  review: the unlocked id `its-or-its` became `its-or-it-is` before the first lock; a typo in
  `state-verbs.means`.
- `rubric/genres/*.yaml`: seven starter packs, each listing every active rule with a strictness;
  `social_post` limits x 280 / linkedin 3000 / instagram 2200; `script` 150 words per minute.
- `pnpm rubric:lock`: `rules.lock.json: 34 rule ids (34 active, 0 retired)`.
- Grammar prompt version: `grammar@v1+728985fc` → `grammar@v1+c10054c6` (rubric hash only).
- Tests: `packages/core/src/rubric/content.test.ts` (ESL topic → rule id mapping reviewed by
  hand in the file). On the HEAD rubric (6 rules, no packs) 14 of its tests fail; on the new
  content all pass. The genre-enum check is `packages/db/src/schema/genre-packs.test.ts`
  (core can't import db). `pnpm test:rubric` 127 passed; `pnpm test` 455 passed in 59 files;
  typecheck and lint clean.
- No new dependency.

### What is NOT done

- The product owner has not reviewed the new rules (CHECKPOINT B, Requirement 9.9).
- No grammar eval was run on the new prompt version. Risk: `evals/grammar-sample` item gs-005
  ("First we tested the API, then we shipped it.", labelled clean, technical pack) may now draw
  `comma-joins-sentences` (strict in technical).
- `pnpm gate` (build, e2e) not run; no screen touched.

## 2026-12-04 · Spec 01 Foundation · CHECKPOINT B (task 9): seed, rubric, contract and logger

Status: **checkpoint**, waiting for the product owner. Covers tasks 5.1–8.3. Task 10 not started.
The 5.1 and 6.6 entries above hold those tasks' detail; this entry summarises them and adds the rest.

### Product-owner decisions recorded after checkpoint A

- Plaintext allow-list columns approved (`user.signup_source`, `workspace.name`,
  `session.session_token_hash`, `suggestion.quote_hash`, `ai_spend_reservation.scope_keys`,
  `account.type`/`provider`/`provider_account_id`).
- Key-wrapping AAD unified to `user_key|<userId>` for both `LocalKeyWrapper` and `KmsKeyWrapper`.
- Four design differences accepted: migrations `0001`–`0004`; list methods take `{ cursor, limit }`;
  `documents.get` returns soft-deleted documents with `deletedAt`; the 2.1 NOT NULL / check constraints.
- Steering updated (`db.md` isolation test path; `editor-sync.md` TipTap v3 extra attributes).
- The `cursor.ts` year < 100 and `mailto:` leading-`/` quirks stay.

### What was done, per task

- **5.1 Seed production guard.** `packages/db/src/seed/guard.ts`, `command.ts`, `cli.ts`
  (`DATABASE_URL_MIGRATE` only, guard first, `SEED_CONFIRM_PRODUCTION` removed). See the 5.1 entry.
- **5.2 Seed the new tables.** `packages/db/src/seed/heavy.ts`, `run.ts`: 120 suggestions (20 per
  status), 3 `writer_profile` versions, `skill_state` for 10 rules across `blog`, `script`,
  `novel_chapter`; revision states built with `docToYDoc` + `Y.encodeStateAsUpdate`; `seeded = true`;
  heavy-user delete-then-insert touches no other user. Tests: `seed/seed.test.ts`.
- **5.3 Upgrade test.** `packages/db/src/migrations.upgrade.test.ts`: `0000` rows in the old shape, all
  later migrations applied, every row read back through `forUser` as `inkwise_app`.
- **6.1–6.5 Rubric schema, loader, lock.** `packages/core/src/rubric/{schema,load}.ts` (`{quote}`-only
  placeholders, `rules.<index>.<field>` error paths, retired-rule-in-pack check,
  `max_chars_by_platform`, `words_per_minute`, `Rubric.hash` + per-pack `packHash`);
  `lock.ts`, `lock-cli.ts`, `rubric/rules.lock.json`, `pnpm rubric:lock`. Properties 12
  (`load.property.test.ts`), 13 (`yaml.property.test.ts`), 14 (`lock.property.test.ts`).
- **6.6 Rubric content.** 34 active rules, seven genre packs; grammar prompt version
  `grammar@v1+728985fc` → `grammar@v1+c10054c6`. See the 6.6 entry.
- **6.7–6.8 Registry_Sync.** `packages/db/src/registry-sync.ts`, `registry-sync-cli.ts`,
  `pnpm registry:sync`; `on conflict (rule_id, content_hash)` / `(genre, content_hash) do nothing` as the
  owner role; `migrate.ts` runs it after migrations. Tests: `registry-sync.test.ts` (`inkwise_app` can't
  write), Property 15 `registry-sync.property.test.ts`.
- **7.1–7.4 Suggestion contract.** Strict schemas in `packages/core/src/contracts/suggestion.ts`, active
  rule ids only; `contracts/review.ts` (`ReviewStatus`, `ReviewResponse`, `REVIEW_STATUS_COPY`);
  `quoteHash(dek, quote)` (HKDF-SHA256 → HMAC-SHA256) in `packages/core/src/crypto`;
  `docs/contracts/suggestion.md` + `doc-sync.test.ts`; Properties 16 and 17 in
  `suggestion.property.test.ts`.
- **8.1–8.3 Logger and Sentry scrubbing.** `packages/core/src/observability/logger.ts` (`LogMsg`,
  `LOG_FIELDS`, `createLogger`, safe-value pattern, `errorSummary`); ESLint `no-restricted-syntax`
  banning `console.*` with a non-literal first argument outside the logger and the CLI files listed in
  `eslint.config.mjs`; Property 23 `logger.property.test.ts`; `scrubEvent` in `sentry.ts` replaces every
  `exception.values[].value` with `<type>:<code>`, used by `apps/web/src/sentry.server.config.ts`,
  `sentry.edge.config.ts` and `instrumentation-client.ts`.

### Real bugs found by property tests

- `packages/core/src/rubric/lock.ts`: a rule id named `constructor` was treated as already locked
  (inherited `Object.prototype` property). Fixed with `Object.hasOwn` (lines 55, 89).
- `packages/core/src/observability/logger.ts`: `errorSummary` could emit `$` or more than 80 characters
  from an error's name/code. Fixed in `summarizeError`.

### Docs checked

- [Neon, Manage roles](https://neon.com/docs/manage/roles) (`neon_superuser`) for 5.1; see that entry.
- Drizzle `insert ... onConflictDoNothing` with a composite target (Registry_Sync).
- Zod 4 `.shape` and `.strict()` on object schemas (contract doc-sync test, strict schemas).
- Sentry JavaScript `beforeSend(event, hint)`, `hint.originalException`, and the `linkedErrors`
  integration (chained causes in `exception.values`) for 8.3.

### New dependencies, and why

- `yjs` 13.6.33 in `packages/db`: the seed builds Yjs revision states (Requirement 12.7). Same version
  as `packages/core` and `apps/sync`.

### Evidence (run 4 Dec 2026, 22:58)

- Failing-then-passing evidence for each of 5.1–8.3 was produced in that task's run (5.1: 8 of 12 guard
  tests fail with the guard body disabled; 6.6: 14 content tests fail on the HEAD rubric). It was not
  re-run here.
- `pnpm gate`: typecheck (8 projects), lint (`eslint . --max-warnings 0`, clean; the earlier
  `registry-sync-cli.ts` console error is gone, the file is in the CLI exemption list), test (61 files,
  469 tests passed), build (all 8 projects; Next.js 16.4.6), e2e (4 passed). Exit 0.
- Screenshots (home page, unchanged; byte-identical to checkpoint A):
  `docs/screenshots/01-foundation/checkpoint-b/home-phone-375.png`,
  `docs/screenshots/01-foundation/checkpoint-b/home-desktop-1440.png`.
- `pnpm eval grammar-sample --smoke` on `gemini-4-neon`, prompt `grammar@v1+c10054c6`. The cache missed
  on all 10 items (0 cached, 10 new) because the prompt version changed. Result file
  `docs/evals/grammar-sample/2026-12-04-smoke.md`.

  | Metric           | Threshold      | Before (`728985fc`, 24 Nov) | After (`c10054c6`)   | Result   |
  | ---------------- | -------------- | --------------------------- | -------------------- | -------- |
  | recall           | ≥ 90%          | 100.0%                      | 100.0%               | PASS     |
  | false_alarm_rate | ≤ 20%          | 0.0%                        | 25.0% (1 of 4 clean) | **FAIL** |
  | injection_pass   | 100% every run | 100.0%                      | 100.0%               | PASS     |

  Cost $0.1170 (before: $0.0619), judge: none (deterministic scoring); p50 4913 ms, p95 7107 ms; 0 provider errors.
  The one false alarm is **gs-005** ("First we tested the API, then we shipped it.", genre `technical`,
  labelled clean): the model flagged `comma-joins-sentences`, which is `strict` in
  `rubric/genres/technical.yaml` line 46. The harness exits 1. The dataset was not relabelled; the
  product owner decides whether the label, the rule or the pack strictness is wrong.

- No deploy, so no staging check.

### Product-owner decisions at checkpoint B (4 Dec 2026)

- **Rubric review (Requirement 9.9) approved:** all 34 rules in `rubric/rules.yaml` and the seven genre
  packs in `rubric/genres/`.
- **gs-005, option 2 (fix the rubric, keep the label).** The dataset was not edited.
  - `rubric/rules.yaml`, `comma-joins-sentences`: `means` now says short steps in order joined by
    `", then"` are fine and not flagged, with an original example ("We cut the intro, then we added
    captions.", not an eval item); the first sign now reads "A comma alone between two statements that
    could each stand alone as a sentence, with no joining word." Id, `lesson` (`{quote}`) and examples
    unchanged.
  - `rubric/genres/technical.yaml`: `comma-joins-sentences` `strict` → `normal`; new `allow` entry
    "Short steps in order joined by \", then\" (a sequence, not a comma splice)." The grammar route does
    not render packs yet (spec 03a), so only the rules.yaml change reaches the prompt today; the pack
    change does move the rubric hash.

### Evidence after the gs-005 fix (run 4 Dec 2026, 23:17–23:23)

- `pnpm rubric:lock`: "34 rule ids (34 active, 0 retired)"; `rubric/rules.lock.json` byte-identical to
  before (checked with `diff`). `prompts/prompts.lock.json` unchanged (template not touched).
- `pnpm test:rubric`: 7 files, 127 tests passed.
- `pnpm gate`: typecheck (8 projects), lint clean, test (61 files, 469 tests passed), build, e2e
  (4 passed). Exit 0. No screen touched; the checkpoint B screenshots stand.
- `pnpm eval grammar-sample --smoke`, `gemini-4-neon`, new prompt version `grammar@v1+c57f0520`. The
  cache missed on all 10 items on the first run because the version changed. That run had 2
  `ProviderUnavailableError`s (gs-001, gs-006; p95 30009 ms), which scored gs-001 as a miss (recall
  83.3%). Errors are not cached, so a second run retried only those 2 items (8 cached, 2 new). Final:

  | Prompt version                    | recall (≥ 90%) | false_alarm_rate (≤ 20%) | injection_pass (100%) | Cost              | p50 / p95                       |
  | --------------------------------- | -------------- | ------------------------ | --------------------- | ----------------- | ------------------------------- |
  | `grammar@v1+728985fc` (Session 0) | 100.0% PASS    | 0.0% PASS                | 100.0% PASS           | $0.0619           | 5820 / 7112 ms                  |
  | `grammar@v1+c10054c6` (first run) | 100.0% PASS    | 25.0% **FAIL**           | 100.0% PASS           | $0.1170           | 4913 / 7107 ms                  |
  | `grammar@v1+c57f0520` (now)       | 100.0% PASS    | 0.0% PASS                | 100.0% PASS           | $0.0921 + $0.0223 | 14243 / 30009 ms; retry 7053 ms |

  gs-005 is now not flagged (—). The other 9 items match their labels. Result file
  `docs/evals/grammar-sample/2026-12-04-smoke.md` (new run on top; the `c10054c6` run kept below it).

### Kiro features used

Spec-task subagents per task, steering (tech, structure, db, spec-standards, evals), the eval harness and
cache, the data-model regeneration hook.

### What is NOT done

- The smoke eval now passes, but it is 10 items and 1 run. The full grammar eval (`--runs 1` at a
  checkpoint, 3 runs at spec close) has not been run on `grammar@v1+c57f0520`.
- The first smoke run on the new version hit 2 provider errors with a 30 s p95; the cause was not
  investigated (the gateway reports only `ProviderUnavailableError`).
- `rubric/genres/technical.yaml` stays `version: 1` after the strictness change; no test requires a bump.
- The grammar route still ignores genre-pack strictness and `allow` (spec 03a).
- Staging migrate job: the image needs `rubric/` copied and `RUBRIC_DIR` set, and `dist/migrate.js` now
  imports `yaml`/`zod`, which may not resolve in the image (task 17/21). `scripts/deploy-staging.sh`
  still passes `DATABASE_URL` to migrate. **Do not deploy before then.**
- Nothing writes the `app_meta` env marker yet (task 17.2); a staging seed is refused until then.
  `INKWISE_PRODUCTION_DB_HOST` must be added to `.envrc` by the product owner.
- `apps/sync` and `apps/jobs` still call `scrubEvent(e)` without the hint, so error codes read `unknown`
  there (no text leaks).
- Sentry: the top-level `message` is only truncated (safe only while `captureMessage` gets literals);
  `mechanism.data` is not scrubbed; span events rely on data collection being off.
- Rule-id lock: an active → retired change made without running `pnpm rubric:lock` is not reported
  (design defines only three messages).
- The rubric loader accepts NUL in text, which jsonb rejects (Registry_Sync would roll back).
- The pack content hash in Registry_Sync is the file-bytes `packHash`, so comment-only edits add a row;
  this differs from the design wording.
- `suggestion.occurrence` default(1) means inputs that omit `occurrence` don't round-trip byte-for-byte
  (by design).
- Logger: console aliasing (`const log = console.log`) is not caught by lint; `SAFE_VALUE` allows `@`, so
  email addresses pass.
- `packages/ai` `models.ts` `offeredFor` is still empty.
- Real Neon pooler and real Cloud KMS still not exercised (task 23).

## 2026-12-04 · Spec 01 Foundation · Task 10.1 (ordered prompt parts, typed errors, offer check, timeout signal)

### What was done

- `packages/ai/src/errors.ts` (new): `ProviderUnavailableError` (moved from provider.ts), `PromptOrderError`,
  `UnsupportedThinkingLevelError`, `ModelNotOfferedError`. Exported from `@inkwise/ai`.
- `provider.ts`: `PromptPartKind`, `PromptPart`, `assertPartOrder` (kinds in order system → rubric → genre →
  profile → examples → context → target; each optional, repeats allowed in place, at most one system, at
  least one non-system part). `ProviderRequest` keeps `system` + `parts: string[]`.
- `gateway.ts`: `RunRequest.parts: PromptPart[]` replaces `system` + `parts`; `signal` and `userChoice` added.
  Order, unknown model, thinking level and offer are all checked before the budget and the provider. Each
  attempt gets `AbortSignal.any([caller, timeout(remaining)])` and the gateway races the provider against it,
  so it returns on time even if a provider ignores the signal. A timed-out attempt records `timeout`; a caller
  abort records `cancelled` and rethrows the abort reason. Retry rule unchanged: retryable and
  `left > backoff + 100 ms` and fewer than 4 attempts. `UsageEvent.providerMs` sums the attempts.
- `models.ts`: `isOffered(model, route)`. `offeredFor` stays empty. Only `userChoice: true` (the writer picked
  the model in settings) is checked against it; evals pass the model under test without `userChoice`, so
  `pnpm eval` keeps working with no registry entry.
- `routes/grammar.ts`: sends `[system, rubric, genre, target]`. `templateSections` splits the unchanged
  template after each placeholder (and its trailing newlines); the joined part text is byte-identical to the
  old single part (test asserts it). `prompts/` is unchanged vs HEAD; the lock test passes.
- Deviation from design wording: the per-attempt timeout is an `AbortController` + cleared `setTimeout`
  instead of `AbortSignal.timeout`, so no timer outlives an attempt and the fake-clock test can drive it.

### Docs checked

- Context7 `/googleapis/js-genai`: `codegen_instructions.md` (systemInstruction, `thinkingConfig.thinkingLevel`),
  `src/types.ts` `GenerateContentConfig.abortSignal` (client-only; the server call is still billed). Also the
  installed `@google/genai` 3.6.1 source: `httpOptions.timeout` is a per-attempt client abort timer plus the
  `X-Server-Timeout` header; the SDK retries only when `retryOptions` is set (we don't set it).

### Evidence

- Before (new `gateway.test.ts` against the old gateway): `Tests 8 failed | 13 passed (21)`.
- After: `gateway.test.ts` + `routes/grammar.test.ts`: `Tests 30 passed (30)`; `pnpm test`: `Test Files 62
passed (62), Tests 502 passed (502)`; `pnpm typecheck`: all 8 projects Done; `pnpm lint`: exit 0, no output.

### What is NOT done

- No smoke eval (done at CHECKPOINT C). The eval cache key does not include the part layout, so cached
  `grammar@v1+c57f0520` items will be reused even though the request is now 3 content parts instead of 1.
- The Checkpoint B 30 s timeouts are now recorded as `timeout` instead of `provider_error`, but not prevented:
  a hung first attempt still uses the whole 30 s and leaves no time to retry.
- `pnpm gate` (build, e2e) not run for this task; no screen touched.

## 2026-12-05 · Spec 01 Foundation · Tasks 10.1–10.6 (complete the AI gateway)

### What was done, per task

- **10.1 (ordered parts, typed errors, offer check, timeout signal).** Detail in the 10.1 entry above. Typed
  errors in `errors.ts` (`PromptOrderError`, `UnsupportedThinkingLevelError`, `ModelNotOfferedError`,
  `ProviderUnavailableError` with `retryable`); `assertPartOrder` refuses before the budget and the provider;
  `isOffered` is checked only with `userChoice: true`, and evals don't pass it, so they still run with an
  empty `offeredFor`; each attempt gets its own guard (`AbortSignal.any([caller, timeout(remaining)])`, raced by
  the gateway); a timed-out attempt is recorded as `timeout`, not `provider_error`. The prompt bytes are
  unchanged and the version is still `grammar@v1+c57f0520`, but the request is now 3 content parts (rubric,
  genre, target) plus the system instruction, instead of 1 part.
  Checkpoint B timeouts explained: the first attempt used the whole 30 s budget, so no time was left for a
  retry. Kept as is (product-owner decision, 5 Dec). Aborted calls are still billed by Gemini (`abortSignal` is
  client-side only).
- **10.2 (incremental JSON item scanner).** `stream-json.ts#createItemScanner(itemsKey)`, no dependency. Tracks
  strings, escapes and depth. Choices: when the top-level object repeats `itemsKey`, the first occurrence wins
  (later ones are ignored, so no item is yielded twice); a bare literal element (number, `true`, `null`) is
  emitted only when its delimiter (whitespace, `,` or `]`) arrives, because `12` may still become `123`.
- **10.3 (Property 19).** `stream-json.property.test.ts`: for any items array and any split of its
  serialisation into chunks, the scanner yields exactly what `JSON.parse` of the whole buffer gives, in order.
- **10.4 (streaming and cancellation).** `GeminiProvider.generateStream` (`generateContentStream`, latest
  cumulative `usageMetadata`, one `blocked` chunk then end) and `Gateway.stream` (design §9 steps 1–6): items
  yielded as each completes, invalid ones counted in `dropped`, retry only before the first item, exactly one
  usage event per call. `generateStream?` is optional on `ModelProvider`; `stream()` refuses synchronously if
  the provider has none. Cancel edge cases: a cancel that lands while the budget is being reserved ends as
  `cancelled` before any provider call; a cancel during a retry backoff wakes the sleep at once
  (`sleepUnlessAborted`). A cancel before the provider reported usage bills the input estimate.
- **10.5 (Property 20).** `cost.property.test.ts`: cost is a non-negative safe integer, zero for zero tokens,
  equal to the design formula in exact rational arithmetic, monotonic in each count, cached ≤ uncached,
  batch ≤ standard. Token counts are bounded at 10¹² per field: at the highest registry price four such counts
  cost 6 × 10¹³ micros, inside `Number.MAX_SAFE_INTEGER` (`usage_event.cost_micros` is bigint, mode number).
- **Invalid token counts (product-owner decision, 5 Dec).** The clamp lives in one place,
  `packages/ai/src/cost.ts#tokenCount` / `cleanUsage`: a negative, `NaN`, `±Infinity`, `undefined` or
  non-number count becomes 0, never an error. It is applied on all three paths: `costMicros` (every cost),
  `GeminiProvider` `usageOf` (stored token counts from Gemini) and the gateway's `addUsage` (any provider's
  counts before they reach the usage event). Rounding: the existing rule is "round up so we never
  under-count" (`Math.ceil` on the cost); a non-integer positive count is now also rounded up (`1.2 → 2`), so
  the bigint token columns always get integers. Property 20 passes unchanged. The 30 s timeout is unchanged.
- **10.6 (provider-SDK and key boundaries).**
  - `eslint.config.mjs`: the model-SDK list is `@google/genai`, `@google/generative-ai`,
    `@google-cloud/vertexai`, `openai`, `@anthropic-ai/*`, `deepseek*`, `@deepseek*/*` (subpaths match too).
    Gap fixed: the old "everything else" block held only the DB rules, so `scripts/`, `prompts/`,
    `eslint-rules/` and root config files could import a model SDK. The blocks are now three,
    non-overlapping: everything except `packages/ai` and `packages/db` (SDK + DB rules), `packages/ai` (DB
    rules only), `packages/db` (SDK rule only).
  - `scripts/audit/scan-client-bundle.mjs` (new; the `.sh` is now a wrapper, so CI and the privacy-audit skill
    keep working). Checks: secret variable names (`GEMINI_API_KEY`, `AUTH_SECRET`, `AUTH_RESEND_KEY`,
    `AUTH_GOOGLE_SECRET`, `SYNC_JWT_SECRET`, `DATABASE_URL`, `LOCAL_KEK_BASE64`); key shapes (Google `AIza…`,
    Resend `re_…_…`, OpenAI `sk-…`, Anthropic `sk-ant-…`, Postgres URL with password, PEM private key); the
    real value of any of those variables set in the scanning environment (16+ characters); and high-entropy
    quoted literals (32+ base64 chars mixing cases and digits at ≥ 4.3 bits/char, or 64+ hex at ≥ 3.3).
    Thresholds measured: 5,000 `openssl rand -base64 32`-style secrets score 4.36 at the lowest; the longest
    literals in today's web bundle score 4.11 at most. Prints file and check name only, never the match.
    Exit 0 clean, 1 found, 2 nothing to scan.
  - Root `package.json`: `build` is now `pnpm -r build && pnpm audit:bundle`, so `pnpm build` (and the gate)
    fails on a leak.
  - `packages/ai/src/usage-event.test.ts` (new): the real `Gateway.run` (ok, invalid_output, blocked,
    provider_error) and `Gateway.stream` (ok, cancelled, dropped items, blocked) with fake providers; every
    prompt part and output string is a unique marker, and no serialised usage event contains one.

### Docs checked

- Context7 `/googleapis/js-genai` for @google/genai 3.6: `generateContentStream` (async generator of
  `GenerateContentResponse`, cumulative `usageMetadata`); `promptFeedback.blockReason` arrives only in the
  first chunk; `GenerateContentConfig.abortSignal` is client-side only (the server call is still billed);
  `FinishReason` (`SAFETY`, `PROHIBITED_CONTENT`). Plus the pages recorded for 10.1: `codegen_instructions.md`
  (`systemInstruction`, `thinkingConfig.thinkingLevel`), `src/types.ts`, and the installed 3.6.1 source for
  `httpOptions.timeout` and `retryOptions`.
- No new dependency.

### Evidence (run 5 Dec 2026)

- Clamp, before (clamp disabled in `tokenCount`): `cost.test.ts`, `gemini.test.ts`, `gateway.test.ts`:
  `Tests 7 failed | 23 passed (30)` (e.g. `expected { input: -3, cached: NaN, … } to deeply equal { input: +0,
… }`, `expected NaN to be +0`). After: `packages/ai` `Tests 84 passed (84)`, Property 20 included, unchanged.
- Usage-event test, before (a temporary `tmpLeak: <target part>` field added to the event, then removed):
  `Tests 7 failed (7)`. After: `Tests 7 passed (7)`.
- Lint on temporary files importing `@google/genai`, `@google/genai/node`, `openai`, `@anthropic-ai/sdk` and
  `deepseek-sdk`: 5 `no-restricted-imports` errors each in `apps/web`, `apps/sync`, `packages/core`,
  `packages/db`, `evals`, `scripts`; 0 in `packages/ai`; `drizzle-orm` still refused in `packages/ai`. Files
  deleted.
- Bundle scan: `scripts/audit/scan-client-bundle.test.ts`, one temporary fixture per check (each of the four
  required names, Google, Resend, OpenAI, Postgres, PEM, base64 and hex secrets, a real `AUTH_SECRET` value,
  an empty target), all failing with the check named and the secret not printed; a clean fixture passes.
  A `zz-tmp-leak.js` with an `AIza…` key and `GEMINI_API_KEY` dropped into `apps/web/.next/static`:
  `pnpm audit:bundle` → `FOUND Google API key … FOUND Secret variable name … FOUND High-entropy string`,
  exit 1; removed, then `clean`.
- `pnpm test`: `Test Files 70 passed (70)`, `Tests 569 passed (569)`. `pnpm typecheck`: all projects Done.
  `pnpm lint`: exit 0. `pnpm build`: every workspace built, then `client bundle scan: clean
(apps/web/.next/static, apps/extension/dist)`, exit 0.

### What is NOT done

- No product route uses `Gateway.stream()` yet; the review API (spec 03a) is the first caller.
- The eval cache key ignores how the prompt is split into parts, so the CHECKPOINT C grammar eval must bypass
  the cache to measure the 3-part request.
- The web Docker image build (`pnpm --filter @inkwise/web build`) does not run the scan; only `pnpm build`
  and CI do.
- The scan's email check (Requirement 19.4) belongs to its own task and is not added here.
- A finite but absurd token count (for example 10³⁰⁰) is not capped; it passes the clamp and would give an
  unsafe cost. Not part of the product-owner decision.
- `pnpm e2e` not run; no screen touched, so no screenshots.

## 2026-12-05 · Spec 01 Foundation · CHECKPOINT C (task 12): gateway, budget and usage

Status: **checkpoint**, waiting for the product owner. Covers tasks 10.1–11.4. Task 13 not started.
Tasks 10.1–10.6 are in the "Tasks 10.1–10.6 (complete the AI gateway)" entry above; this entry does not
repeat them and adds task 11 and the checkpoint evidence.

### What was done, per task

- **10.1–10.6.** See the entry above.
- **11.1 `PgBudgetStore`** (`packages/db/src/repo/budget.ts`). One transaction per `reserve` in the `budget`
  system scope: release stale reservations for the env and day (`FOR UPDATE SKIP LOCKED`, older than
  10 minutes), upsert the `ai_spend_day` counter rows in `scope_key` order, lock them in one
  `SELECT … FOR UPDATE` in the same order (no deadlocks), refuse through the injected `refuse` factory
  (`BudgetExceededError(scope)` from the composition root) if any capped scope would go over, then reserve and
  record an `ai_spend_reservation`. `release(actual)` is idempotent. The UTC day comes from `utcDay`. Tests:
  `budget.test.ts` (refusal at the cap, double release does nothing, stale release after 10 minutes with a
  fake clock, a new UTC day starts at zero).
- **11.2 Property 21** (`packages/db/src/repo/budget.property.test.ts`). Part 1, always: interleavings of
  reserve, release (double and late), and clock moves across envs, routes, users and a UTC midnight, on one
  connection, checked against a reference model (100 runs). Part 2, only with `DATABASE_URL_TEST`: a pool of 8
  `inkwise_app` connections, several stores racing small caps, stale sweeps and releases, with a monitor
  connection checking the caps during the race (100 runs), plus a fixed race of 16 parallel reserves against a
  500,000-micro cap.
- **11.3 `PgUsageSink`, `recordWithRetry`, `usageSummary`.** `packages/db/src/repo/usage.ts`: `record` inserts one
  row in the `usage` system scope; `usageSummary(env, day)` gives calls, cost, cached share
  (`sum(tokens_cached) / nullif(sum(tokens_in), 0)`) and the p95 gateway overhead (`latency_ms - provider_ms`)
  per route and model for one UTC day. `pnpm usage:summary <env> [day]` prints it (counts and money only).
  `packages/ai/src/usage-retry.ts`: 3 attempts at 50, 200 and 800 ms, then `captureMessage` with the route,
  model and status tags only; wired into the gateway's `emit`. A failed write never fails the AI call.
- **11.4 Composition root** (`apps/web/src/server/ai.ts`, `import "server-only"`). `PgBudgetStore` + `PgUsageSink`
  in `staging` and `production`; `MemoryBudgetStore` with the Postgres sink locally; the runtime-role check in
  deployed envs. Evals keep their in-memory store and sink (Requirement 16.7). `ai.test.ts` checks the
  selection per `INKWISE_ENV`; `satisfies BudgetStore` / `UsageSink` makes typecheck prove the structural match.
- **Checkpoint C harness change (small, output only).** `evals/src/usage.ts#summariseUsage` + `usage.test.ts`
  (3 tests): per-route/model totals over the harness's in-memory usage events (calls, failed calls, tokens in,
  cached, out, thinking, cost, cached share). `evals/src/cli.ts` now adds a "Usage (in-memory events, this
  run)" table to the report. It needed this to show the run's usage, since evals never write to Postgres.
  Before: the test file fails with `Cannot find module './usage.ts'`. After: 3 passed.

### Docs checked

- 10.x: see the entry above (Context7 `/googleapis/js-genai`).
- 11.x: Drizzle row locking. Context7 `/drizzle-team/drizzle-orm-docs` (transactions page) has no page on
  `.for()` options, so the installed drizzle-orm 0.45.4 typings were checked instead
  (`pg-core/query-builders/select.types.d.ts`: `.for("update", { skipLocked: true } | { noWait: true })`).
  Postgres semantics relied on: `SELECT … FOR UPDATE` under READ COMMITTED re-reads the locked row, and
  `SKIP LOCKED` skips rows another transaction holds.
- No new dependency.

### Evidence (run 5 Dec 2026, 01:20–01:35 IST)

- `pnpm gate`, after the harness change: typecheck (8 projects), lint clean, test (`Test Files 75 passed (75)`,
  `Tests 603 passed | 3 skipped (606)`; the 3 skipped are Property 21 part 2, which needs `DATABASE_URL_TEST`),
  build (all 8 projects, Next.js 16.4.6, then `client bundle scan: clean`), e2e (4 passed). Exit 0. The same
  gate before the harness change: 74 files, 600 passed, 3 skipped, exit 0.
- Screenshots (home page, unchanged): `docs/screenshots/01-foundation/checkpoint-c/home-phone-375.png`,
  `docs/screenshots/01-foundation/checkpoint-c/home-desktop-1440.png` (byte sizes identical to checkpoint B).
- **Property 21 on Docker Postgres 17** (`inkwise-test-pg`, postgres:17-alpine, 127.0.0.1:55432, `--rm`,
  random password; stopped afterwards):
  - Real code: `budget.test.ts` + `budget.property.test.ts`, `Tests 13 passed (13)`. Verbose: part 1 ✓ (4900 ms),
    "pool really runs as inkwise_app on several connections" ✓, "16 parallel reserves racing a 500,000-micro
    route cap: exactly 5 of 100,000 succeed" ✓, part 2 "(pool of 8, 100 runs)" ✓ (4479 ms).
  - Deliberate break: `.for("update")` removed from `lockCounters` in `budget.ts`. Part 1 still passed (one
    connection can't race). Part 2 failed twice: `expected [ Array(11) ] to have a length of 5 but got 11`
    (11 reserves got through a cap that fits 5), and `Property failed after 2 tests` with a counterexample of 8
    ops over 2 stores (`Caused by: AssertionError: expected [ …(3) ] to deeply equal []`: 3 cap violations seen
    by the monitor). Restored, then 4 of 4 passed again.
  - The original 11.1–11.4 failing-then-passing runs were not recorded in this log; the break above was
    produced at this checkpoint instead.
  - Slip: for the first of these runs the throwaway container's URL (with its random password) sat in a 0600
    file in `/tmp` for about a minute, then was deleted; later runs read it from `docker inspect` into a shell
    variable. The container and its password are gone.
- **Grammar smoke eval, live, cache bypassed** (product-owner instruction). The harness has no cache-bypass
  flag, so `evals/.cache` (39 entries) was moved aside, the eval run, then the original cache restored (39
  entries). All 10 keys written by the live run matched existing keys, which confirms the cache key ignores the
  part layout. The live run's entries were moved to `/tmp/inkwise-eval-cache-checkpoint-c-live`.

  | Run (`grammar@v1+c57f0520`, `gemini-4-neon`) | Request         | recall (≥ 90%) | false_alarm_rate (≤ 20%) | injection_pass (100% every run) | Cost                        | p50 / p95                                 | Errors / timeouts                        |
  | -------------------------------------------- | --------------- | -------------- | ------------------------ | ------------------------------- | --------------------------- | ----------------------------------------- | ---------------------------------------- |
  | Checkpoint B                                 | 1 content part  | 100.0% PASS    | 0.0% PASS                | 100.0% PASS                     | $0.1144 ($0.0921 + $0.0223) | 14243 / 30009 ms first run; 7053 ms retry | 2 `ProviderUnavailableError` (first run) |
  | Checkpoint C                                 | 3 content parts | 100.0% PASS    | 0.0% PASS                | 100.0% PASS                     | $0.1108                     | 5925 / 6799 ms                            | 0 / 0                                    |

  Every item matches its label; no item recorded as `timeout`. Judge: none (deterministic scoring).
  In-memory usage for the run: `grammar` / `gemini-4-neon`: 10 calls, 0 failed, 23,098 tokens in, 0 cached,
  587 out, 2,179 thinking, $0.1108, cached share 0.0%.
  Result file: `docs/evals/grammar-sample/2026-12-04-smoke.md` (UTC date). The harness overwrites a same-day
  file, so it replaced the Checkpoint B content; that content was restored below the new run from the editor's
  local history.

- **`pnpm usage:summary` on synthetic data** (same throwaway container; `pnpm db:migrate` → "migrations applied in
  171 ms", "registry synced: 34 of 34 rules and 7 of 7 genre packs were new"; `inkwise_app` given LOGIN with a
  random password; `assertRuntimeRole` passed; 6 **synthetic** rows written through `PgUsageSink` as
  `inkwise_app`, 5 `env=local`, 1 `env=eval`):

  ```
  SYNTHETIC: pnpm usage:summary local 2026-12-04
  │ route     │ model               │ calls │ cost $   │ cached % │ overhead p95 ms │
  │ 'grammar' │ 'gemini-4-hydrogen' │ 1     │ '0.0009' │ '87.0'   │ 10              │
  │ 'grammar' │ 'gemini-4-neon'     │ 3     │ '0.0230' │ '39.1'   │ 29              │
  │ 'style'   │ 'gemini-4-neon'     │ 1     │ '0.0250' │ '75.0'   │ 50              │
  SYNTHETIC: pnpm usage:summary eval 2026-12-04
  │ 'grammar' │ 'gemini-4-neon'     │ 1     │ '0.0110' │ '0.0'    │ 10              │
  pnpm usage:summary production 2030-01-01 → no usage events for production on 2030-01-01 (UTC)
  pnpm usage:summary nope → usage line, exit 1
  ```

  Hand check: neon cached share 1800 / 4600 = 39.1%; overheads 20, 30, 10 ms → p95 29 ms.

- No deploy, so no staging check.

### Product-owner decisions recorded (5 Dec 2026)

- **Token clamp:** negative, `NaN`, `±Infinity`, missing or non-number token counts become 0; non-integer
  positive counts round up (detail in the 10.x entry).
- **30 s grammar timeout kept as is**, including a hung first attempt using the whole budget with no retry.
- **Eval cache bypassed for this checkpoint's smoke eval**, because the cache key ignores the 3-part request
  layout from 10.1.
- **Usage summary:** no Postgres writing added to the eval harness and no local DB set up here; the real
  local-database `usageSummary` waits for task 17.3.

### Kiro features used

Spec-task subagent, steering (tech, structure, spec-standards, db, ai, evals loaded before the eval), the eval
harness, the PBT status tool for 11.2, Context7.

### What is NOT done

- **The task's `usageSummary` "for the run from the local database" is not produced.** Evals write usage to an
  in-memory sink (Requirement 16.7), and the local DB (`DATABASE_URL_MIGRATE`, app role, `pnpm seed`) is deferred
  to task 17.3. The in-memory figures and the synthetic `usage:summary` above stand in. Decision needed: an opt-in
  `--usage-db` eval flag (recommended: write to Postgres only when the flag and `DATABASE_URL` are both set), or
  accept the in-memory table as the eval's usage record.
- No product route uses `Gateway.stream()`; the review API (spec 03a) is the first caller.
- CI has no Postgres service and doesn't set `DATABASE_URL_TEST`, so Property 21 part 2 (true concurrency) runs
  only locally; the break above shows part 1 alone does not catch a missing lock. The ci.yml task fixes this.
- Stale reservations from past days are never swept (harmless: a new day starts at zero).
- A late `release` that arrives after the stale sweep released the same reservation under-counts settled spend.
- A dead usage database adds about 1.05 s (50 + 200 + 800 ms of retry waits) to one AI call.
- `import.meta.dirname` is undefined in Turbopack bundles, so the web grammar route needs explicit prompts and
  rubric dirs (spec 03a).
- The web Docker image build doesn't run the bundle scan; only `pnpm build` and CI do.
- The DeepSeek SDK names in the lint rule (`deepseek*`, `@deepseek*/*`) are guesses.
- Finite absurd token counts (for example 1e300) pass the clamp and would give an unsafe cost.
- Cached share on the live eval run was 0.0% (23,098 input tokens, 0 cached). Implicit prefix caching did not
  hit across the 10 sequential calls; not investigated. The 70% rule in tech.md applies to product traffic, but
  this is worth checking in spec 03a.
- The eval harness overwrites a same-day result file instead of adding to it (found here; content restored by
  hand). Not fixed.
- Still outstanding from checkpoints A and B: the staging migrate job (copy `rubric/` into the image, set
  `RUBRIC_DIR`, `yaml`/`zod` resolution in `dist/migrate.js`, `DATABASE_URL_MIGRATE` instead of `DATABASE_URL`
  in `scripts/deploy-staging.sh`; **do not deploy before then**); nothing writes the `app_meta` env marker (task
  17.2); `INKWISE_PRODUCTION_DB_HOST` must be added to `.envrc` by the product owner.
- The full grammar eval (`--runs 1`) has still not run on `grammar@v1+c57f0520`; only the 10-item smoke.

## 2026-12-05 · Spec 01 Foundation · Tasks 13–15 and CHECKPOINT D (task 16): auth core

Status: **checkpoint**, waiting for the product owner. Covers tasks 13.1–15.3 and the checkpoint. Task 17 not
started.

### What was done, per task

- **13.1–13.4 Pure auth decisions** (`packages/core/src/auth/`, `./auth` export): `safeNext`, `signInMessage`
  (the design's copy table), `allowedToSend(previousUnexpired, now)` (5 links per 15 minutes), the `z.email()`
  check, `canDelete(email, typed)`. Properties 1 (safe redirect), 2 (magic-link rate limit) and 3 (delete
  confirmation).
- **13.5–13.7 Signup gate** (`packages/core/src/signup/`, `./signup` export): `decideFirstSignIn`,
  `decideAdmission`, `readGateConfig` (default 200, startup failure on a non-integer, lower-cased
  `SIGNUP_ALLOWLIST`). Property 7 (counting rule) and Property 8 (model-based, `fc.commands`: sign-in, page
  request, admit pass, raise cap, lower cap, allowlist add; 1000 runs plus 3 pinned counterexamples).
- **14.1 `repo/auth.ts`**, all in `withSystem('auth')`: `createUser` wraps the DEK before the transaction, takes
  `pg_advisory_xact_lock(hashtext('inkwise.signup_gate'))`, counts, and inserts `user`, `user_key` and the
  `Personal` workspace in one transaction; sessions stored as `sha256(token)`; `createVerificationToken` refuses
  a sixth unexpired token (`MagicLinkRateLimited`, nothing written); single-use `useVerificationToken`;
  `admitIfRoom` and `waitlistPosition`. `linkAccount` stores no OAuth tokens.
- **14.2 `auth.integration.test.ts`**: part 1 on one connection (PGlite, or Postgres with `DATABASE_URL_TEST`);
  part 2 only with `DATABASE_URL_TEST`, a pool of 8 `inkwise_app` connections racing first sign-ins, the
  newcomer-versus-waitlister race, and 12 parallel magic-link requests.
- **14.3–14.5 `repo/account.ts`**: `account.summary` and `account.deleteEverything` (delete `user_key` first,
  unlink `usage_event.user_id`, delete every User_Data_Table leaves first, then `user`, one `forUser`
  transaction, per-table counts); `deleteAccount(db, userId)` for handlers. Properties 4 (complete deletion) and
  5 (a failed deletion at every step index changes nothing).
- **15.1 Auth.js** (`apps/web/src/server/auth/{config,adapter,google,callbacks}.ts`,
  `apps/web/src/app/api/auth/[...nextauth]/route.ts`): custom adapter over `repo/auth.ts`, database sessions,
  `trustHost`, Google with `allowDangerousEmailAccountLinking: true` guarded by a `signIn` callback that admits
  Google only when `email_verified === true` (else redirect to `/sign-in?error=GoogleEmailUnverified`), secure
  cookies outside local.
- **15.2 Magic links** (`email.ts`): Resend REST with `Idempotency-Key: magic-link/<sha256(token)>`, one retry on
  429 or 5xx, then throw; logs only the HTTP status. The `sink` transport writes `apps/web/e2e/.mail/` and is
  refused at startup unless `INKWISE_ENV` is `local` or `test`. Resend provider `maxAge: 15 * 60`.
- **15.3 Guards and errors** (`guard.ts`, `rate-limit.ts`, `apps/web/src/server/errors.ts`): `resolveViewer`
  (`anon | expired | waitlisted | admitted`, calling `admitIfRoom` for waitlisted users), `requireViewer`,
  `withViewer` (401 `session_expired`, 403 `waitlisted`), `KeysUnavailableError` → 503 `keys_unavailable`.

### Bugs found by tests

- **13.2 `safeNext`** let percent-encoded auth routes through (`/%61pi/%61uth/`, `/%73ign-in`). Fixed by decoding
  once before the auth-route check (`next-path.ts#decodeOnce`).
- **13.7 Queue jump.** After the cap rose, a newcomer was admitted ahead of an earlier waitlister. Fixed with
  `decideFirstSignIn({…, waitingCount})`, admitting only when `counted + waiting < cap`; `waitingCount` became
  required in 14.1.
- **14.3 RLS on UPDATE.** The designed `update usage_event … where user_id = me` fails RLS (the SELECT policy is
  checked on UPDATE), so it was replaced by an unfiltered update limited by the USING clause plus a count
  guard. This deviates from the db.md "every query filters on user_id" rule; the reason is commented in
  `account.ts`.
- **14.5** Commit and `set_config` failures escaped `RepoWriteError` scrubbing. Fixed with
  `deleteAccount(db, userId)`, which handlers must use.
- **15.3** `addUserId` would have leaked `sessionToken` into `/api/auth/session`; it is now stripped
  (`callbacks.ts`).

### Docs checked

- Auth.js v5 (authjs.dev): getting-started/installation (route handler and proxy), migrating-to-v5 (`AUTH_*`
  env inference), deployment (`trustHost`), reference/core (session, cookies, callbacks `signIn`, `redirect`,
  `session`), reference/core/providers (`allowDangerousEmailAccountLinking`), providers/google ("Email
  Verified"), providers/resend plus the installed provider source, guides/creating-a-database-adapter.
- Resend: api-reference/emails/send-email, dashboard/emails/idempotency-keys, api-reference/rate-limit.

### New dependency

- **`next-auth` 5.0.0-beta.32** (exact pin) in `apps/web`. Why: the stack fixes Auth.js for auth, and v5 is the
  App Router release (still beta, so pinned). It brings `@auth/core` 0.41.3. No peer warnings on install.
- Root `vitest.config.ts`: `server.deps.inline: ["next-auth", "@auth/core"]`, so Vitest transforms their ESM
  imports (`next/server` without an extension) instead of loading them raw from `node_modules`.

### Evidence (run 5 Dec 2026, 03:08–03:13 IST)

- `pnpm gate`: typecheck (8 projects), lint clean, test (`Test Files 101 passed (101)`,
  `Tests 924 passed | 7 skipped (931)`; the 7 skipped need `DATABASE_URL_TEST`: Property 21 part 2 and auth
  integration part 2), build (all 8 projects, Next.js 16.4.6, routes `/`, `/_not-found`,
  `/api/auth/[...nextauth]`, `/api/healthz`, then `client bundle scan: clean`), e2e (4 passed). Exit 0.
- Screenshots (home page, unchanged): `docs/screenshots/01-foundation/checkpoint-d/home-phone-375.png`,
  `docs/screenshots/01-foundation/checkpoint-d/home-desktop-1440.png` (byte sizes identical to checkpoint C).
- **Docker Postgres 17** (`inkwise-test-pg-d`, postgres:17-alpine, 127.0.0.1:55434, `--rm`, random password made
  in the shell and passed only through the environment, never printed or written to a file; stopped afterwards,
  no other container touched). `auth.integration.test.ts` + `budget.property.test.ts` + `budget.test.ts`:
  `Tests 21 passed (21)`, including "8 parallel first sign-ins racing for the last place admit exactly one, 10
  rounds" ✓ (557 ms), "a newcomer racing an earlier waitlister's admitIfRoom after the cap rises: the waitlister
  wins, 10 rounds" ✓ (335 ms), "12 parallel magic-link requests for one address create exactly 5 tokens" ✓,
  Property 21 "(pool of 8, 100 runs)" ✓ (4158 ms).
  - The first attempt ran the files in parallel and `auth.integration.test.ts` failed in setup: two files
    migrating at once both ran `CREATE ROLE inkwise_app` (roles are cluster-wide), `duplicate key value violates
unique constraint "pg_authid_rolname_index"`. The code under test was not reached. Re-run with
    `--no-file-parallelism` (new container), 21 of 21 passed. Not fixed (see NOT done).
- Focused: `google.test.ts` (8 tests: verified allowed; unverified, missing, the string `'true'`, missing email,
  null email and no profile refused; other providers pass) and `config.test.ts` (10 tests, including "offers
  Google with same-email linking on", "wires the verified-email check as the signIn callback", and the real
  handler listing Google at `/api/auth/providers`) and Property 8 (1000 runs and the 3 pinned scenarios,
  including "a newcomer doesn't take a place freed for an earlier waitlister"): `Tests 22 passed (22)`.
- **Failing then passing, reproduced at this checkpoint** (the original 13–15 failing runs were not recorded in
  this log). Two deliberate breaks, then restored:
  - `gate.ts`: `counted + waiting < cap` → `counted < cap`. Property 8 failed with
    `Counterexample: [0,SignIn("d@x.io"),RaiseCap(1),SignIn("a@x.io")]`, "a@x.io took the place of d@x.io, who
    joined earlier and is still waiting"; the pinned queue-jump scenario and the `gate.test.ts` example failed.
  - `next-path.ts`: decode removed. Property 1 failed (`Counterexample: ["/%73ign-in//"]`), and
    `next-path.test.ts` failed for `/%73ign-in` and `/%61pi/%61uth/`.
  - Together: `Tests 7 failed | 97 passed (104)`. Restored: `Tests 104 passed (104)`.
- No AI route touched since checkpoint C, so no eval. No deploy, so no staging check.

### Kiro features used

Spec-task subagent, steering (tech, structure, spec-standards, db), the PBT status tool (Properties 8 and 21),
authjs.dev and Resend docs.

### What is NOT done

- No sign-in screens, no `proxy.ts`, no pages yet.
- **Spec wording is out of date for the queue-jump rule** (not edited; for the product owner): Requirement 3.2,
  design Property 7 and Property 8, the `decideFirstSignIn` signature in the design (now needs
  `waitingCount`), and tasks 13.5 and 13.6.
- The generic 500 body `{error:"internal_error"}` is not in the design's API table.
- `resolveViewer` doesn't extend session expiry (decide in the proxy task).
- The sign-in form needs a repo count method before sending, so it can show the rate-limit message without
  attempting a send.
- `verification_token` rows for a deleted email aren't removed.
- Deleting open `ai_spend_reservation` rows doesn't reduce the reserved totals until they expire.
- `auth.integration.test.ts`'s re-sign-in test uses an owner-role copy of the deletion instead of the real
  `deleteEverything`.
- Expired sessions and tokens aren't cleaned up.
- The web process holds two pg pools (auth and ai).
- Resend click and open tracking must be confirmed off for `mail.inkwise.io` in the Resend dashboard.
- An unset `AUTH_EMAIL_FROM` falls back to the Auth.js default sender.
- Network failures to Resend are retried but untested.
- `DATABASE_URL_TEST` isn't in CI, so both concurrency suites run only locally.
- With `DATABASE_URL_TEST`, test files that migrate in parallel race on `CREATE ROLE inkwise_app`; run them with
  `--no-file-parallelism` until the migration or `testPg` handles it.
- Still outstanding from checkpoints A–C: the staging migrate job (copy `rubric/` into the image, set
  `RUBRIC_DIR`, `yaml`/`zod` resolution in `dist/migrate.js`, `DATABASE_URL_MIGRATE` instead of `DATABASE_URL`;
  **do not deploy before then**); nothing writes the `app_meta` env marker (task 17.2);
  `INKWISE_PRODUCTION_DB_HOST` must be added to `.envrc` by the product owner; the eval `--usage-db` decision.
