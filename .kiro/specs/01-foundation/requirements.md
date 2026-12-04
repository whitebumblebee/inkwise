# Requirements Document

## Introduction

Spec 01 (Foundation) builds what every later spec plugs into: accounts, the signup cap and
waitlist, the core data model with per-user isolation and encryption at rest, the rubric and
genre data, the Suggestion contract, the shared ProseMirror document schema, the AI gateway
finished for production use, the eval harness, and seed data. Source: `docs/briefs/01-foundation.md`,
plus the Session 0 decisions in `docs/roadmap.md` (the document schema and the signup cap
move into spec 01) and `.kiro/steering/tech.md`.

### What Session 0 already built (reused, not re-specified)

| Piece | Where | State | What spec 01 adds |
|---|---|---|---|
| Envelope encryption (AES-256-GCM, AAD `user_id\|table\|column\|row_id`, key version in ciphertext) | `packages/core/src/crypto` | Done, property-tested | A Cloud KMS key wrapper; data-key loading per request (Requirement 7) |
| Tables `user`, `workspace`, `user_key`, `book`, `document`, `revision`, `usage_event` | `packages/db/src/schema` | Done, migration `0000` | Auth.js tables, `suggestion`, `rule`, `genre_pack`, `writer_profile`, `skill_state`, `ai_spend_day`; RLS; `db.forUser` (Requirements 5–7) |
| Rubric Zod schema and loader, 6 sample rules | `packages/core/src/rubric`, `rubric/rules.yaml` | Schema done; content is a sample | The full rubric content and genre pack files (Requirements 9–10) |
| Suggestion contract (draft Zod schema, `acceptModelSuggestions`) | `packages/core/src/contracts/suggestion.ts` | Draft | The final contract and `docs/contracts/suggestion.md` (Requirement 11) |
| Gateway: registry, prices, budget reservation (in-memory store), retries, timeouts, structured output, blocked status, usage events | `packages/ai/src` | Done for non-streaming calls | Streaming, a Postgres budget store, a Postgres usage sink, cancellation (Requirements 13–15) |
| Prompt files, versions, lock file | `prompts/`, `packages/ai/src/prompts` | Done | Nothing |
| Eval harness: `pnpm eval <name> [--smoke] [--runs N]`, cache, report to `docs/evals/<name>/<date>.md`, `grammar-sample` eval | `evals/` | Done; smoke result 24 Nov 2026 | A full 3-run result file at checkpoint (Requirement 16) |
| Heavy seed: 300 documents, a 60,000-word book, 3 months of history | `packages/db/src/seed` | Done for existing tables | Seed rows for the new tables (Requirement 17) |
| Sentry options with all data collection off | `packages/core/src/observability` | Done | A text-leak canary test across the new flows (Requirement 19) |
| Gates, CI, Cloud Run staging deploy | `package.json`, `.github/workflows/ci.yml`, `scripts/deploy-staging.sh` | Done | Staging runs auth, migrations and RLS (Requirement 20) |
| Help-level state machine skeleton | `packages/core/src/help` | Skeleton (spec 05 finalises) | Only the `skill_state` table that stores its result |

### Not in this spec

The editor UI and the library design (spec 02), the review itself and genre-pack tuning
(spec 03a), writer-profile jobs and traits (spec 04), help-level thresholds (spec 05),
`api_token` and the MCP server (spec 06), the judge account, landing and onboarding (spec 07),
`job_run` (added by the first spec that ships a job). Export of a user's data is spec 02.

### Performance numbers

Brief 01 has no performance numbers of its own. The numbers in Requirement 18 are proposed
by this spec so that the foundation does not block the later budgets (a 10,000-word document
opens in under 1 s; first suggestions within 3 s of a pause). The product owner can change them.

### Screens

None of the screens in this spec is designed in `docs/design/screens/`. Each is composed from
`docs/design/tokens.css` and the patterns in `docs/design/components.md`, and flagged at the
checkpoint (as `.kiro/steering/ui.md` requires).

## Glossary

- **Web_App**: the Next.js application in `apps/web`, including its pages and server code.
- **Auth_Service**: the Auth.js (`next-auth@5`) configuration and handlers in `apps/web/src/server/auth`, with the Google provider and the Resend email (magic link) provider.
- **Magic_Link**: a single-use sign-in link sent by email through Resend.
- **Session**: an Auth.js database session that identifies the signed-in User.
- **User**: a person with a row in the `user` table.
- **Signup_Gate**: the server code that decides, at first sign-in, whether a new User is admitted or waitlisted.
- **SIGNUP_CAP**: the configured maximum number of admitted, non-seeded Users (default 200).
- **Allowlist**: the configured list of email addresses (judges and invited people) that bypass SIGNUP_CAP.
- **Admitted_User**: a User whose `waitlisted` flag is false.
- **Waitlisted_User**: a User whose `waitlisted` flag is true.
- **Account_Deleter**: the server code that deletes a User's account and all of the User's data.
- **Data_Layer**: the `@inkwise/db` package: Drizzle schema, migrations and the scoped repository.
- **Scoped_Repository**: the object returned by `db.forUser(userId)`; the only way application code reads or writes user data.
- **RLS_Policy**: a Postgres row-level-security policy `user_id = current_setting('app.user_id')::uuid` on a table.
- **User_Data_Table**: every table that holds a `user_id` column, except `usage_event` rows whose `user_id` is null.
- **Global_Registry**: the tables `rule` and `genre_pack`, which hold no user data.
- **Data_Key**: a User's 256-bit AES key, stored only wrapped in `user_key`.
- **Key_Wrapper**: the component that wraps and unwraps Data_Keys: `KmsKeyWrapper` (Cloud KMS) in staging and production, `LocalKeyWrapper` in local development and tests.
- **Encrypted_Column**: a `bytea` column whose name ends in `_enc`, written only through `@inkwise/core/crypto`.
- **Writer_Text**: any text written by a User or derived from it: document content, titles, intents, revision states, suggestion quotes, explanations and rewrites, profile traits and evidence.
- **Rubric**: the file `rubric/rules.yaml`.
- **Rule**: one entry in the Rubric.
- **Genre_Pack**: one file `rubric/genres/<genre>.yaml`.
- **Genre**: one of `script`, `blog`, `social_post`, `novel_chapter`, `short_story`, `technical`, `email`.
- **Rubric_Loader**: the code in `packages/core/src/rubric` that parses and validates the Rubric and Genre_Packs.
- **Registry_Sync**: the step that copies the Rubric and Genre_Packs into the Global_Registry tables.
- **Suggestion_Contract**: the Zod schemas in `packages/core/src/contracts` and the document `docs/contracts/suggestion.md` that define one Suggestion and one review response.
- **Suggestion**: one item that conforms to the Suggestion_Contract.
- **Doc_Schema**: the shared ProseMirror schema in `packages/core/src/doc`, used by the editor, the sync server and the seed script.
- **Gateway**: the `Gateway` class in `packages/ai`, the only code that calls a model.
- **Usage_Event**: one row in `usage_event` describing one Gateway call.
- **Budget_Store**: the store that reserves and settles AI spend against the daily caps in `packages/ai/src/budget.config.ts`.
- **Model_Registry**: `packages/ai/src/models.ts`.
- **Eval_Harness**: the `evals/` package run by `pnpm eval <name>`.
- **Seed_Script**: `pnpm seed` in `packages/db`.
- **Heavy_User**: the seeded account `heavy@inkwise.test`.
- **Gate**: the command `pnpm gate` (typecheck, lint, test, build, e2e).
- **Staging**: the Cloud Run services in asia-southeast1 with the Neon `staging` branch.
- **Logger**: the structured server logger used by `apps/web`, `apps/sync` and `apps/jobs`.

## Requirements

### Requirement 1: Sign in with Google and with a magic link

**User Story:** As a writer, I want to sign in with my Google account or with a link sent to my email, so that I can reach my writing without a password.

#### Acceptance Criteria

1. THE Web_App SHALL serve a sign-in screen at `/sign-in` that offers "Continue with Google" and an email field for a Magic_Link.
2. WHEN a person completes Google sign-in, THE Auth_Service SHALL create a Session for the User with that verified email address.
3. WHEN a person submits a valid email address on `/sign-in`, THE Auth_Service SHALL send a Magic_Link to that address through Resend and THE Web_App SHALL show `/sign-in/check-email`.
4. WHEN a person opens an unused, unexpired Magic_Link, THE Auth_Service SHALL create a Session for the User with that email address.
5. WHEN a Google sign-in and a Magic_Link sign-in use the same email address, THE Auth_Service SHALL sign both in to the same User.
6. WHEN sign-in succeeds and the sign-in URL carries a `next` parameter that is a path on the Web_App, THE Web_App SHALL redirect to that path.
7. WHEN sign-in succeeds without a valid `next` parameter, THE Web_App SHALL redirect to `/write`.
8. IF the `next` parameter points outside the Web_App's origin, THEN THE Web_App SHALL ignore the parameter and redirect to `/write`.
9. IF a person opens a Magic_Link that has expired or was already used, THEN THE Web_App SHALL show `/sign-in` with the message "That link has expired. Enter your email for a new one."
10. IF a person submits an email field that is not a valid email address, THEN THE Web_App SHALL show "Enter an email address like name@example.com." next to the field and send no email.
11. IF Resend fails to accept the email, THEN THE Web_App SHALL keep the person on `/sign-in` with the message "We couldn't send the email. Try again in a minute."
12. IF the person cancels or Google rejects the Google sign-in, THEN THE Web_App SHALL show `/sign-in` with the message "Google sign-in didn't finish. Try again or use your email."
13. WHILE a sign-in request is in progress, THE Web_App SHALL show the pressed button in its loading state with its label kept and SHALL disable both sign-in buttons.
14. WHEN a person requests more than 5 Magic_Links for the same email address within 15 minutes, THE Auth_Service SHALL refuse the request and THE Web_App SHALL show "Too many links requested. Try again in 15 minutes."

### Requirement 2: Sessions and sign out

**User Story:** As a writer, I want to sign out and to be sent back to sign-in when my session ends, so that nobody else can use my account on a shared device and I don't lose my place.

#### Acceptance Criteria

1. WHEN a signed-in User chooses "Sign out", THE Auth_Service SHALL delete the User's current Session and THE Web_App SHALL redirect to `/sign-in`.
2. WHEN a request without a valid Session asks for any page other than `/`, `/sign-in`, `/sign-in/check-email` or `/account-deleted`, THE Web_App SHALL redirect to `/sign-in?next=<requested path>`.
3. WHEN a request without a valid Session calls any Web_App API that reads or writes user data, THE Web_App SHALL respond with HTTP 401 and a JSON body `{ "error": "session_expired" }`.
4. IF a Session has expired, THEN THE Web_App SHALL show `/sign-in` with the message "You were signed out. Sign in to carry on where you were." and keep the requested path in `next`.
5. THE Auth_Service SHALL store Session tokens only in cookies marked `HttpOnly`, `Secure` (outside local development) and `SameSite=Lax`.

### Requirement 3: Signup cap and waitlist

**User Story:** As the product owner, I want signup open but capped until public launch, so that AI spend stays within budget while judges and invited people still get in.

#### Acceptance Criteria

1. THE Signup_Gate SHALL read SIGNUP_CAP from configuration and SHALL use 200 when SIGNUP_CAP is not set.
2. WHEN a person signs in for the first time and the number of Admitted_Users that are not seeded is below SIGNUP_CAP, THE Signup_Gate SHALL create the User as an Admitted_User.
3. WHEN a person signs in for the first time and the number of Admitted_Users that are not seeded is equal to or above SIGNUP_CAP, THE Signup_Gate SHALL create the User as a Waitlisted_User.
4. WHEN a person whose email address is on the Allowlist signs in for the first time, THE Signup_Gate SHALL create the User as an Admitted_User whatever the count, and SHALL record `signup_source` as `allowlist`.
5. WHILE a User is a Waitlisted_User, THE Web_App SHALL show `/waitlist` for every page request and SHALL respond with HTTP 403 and `{ "error": "waitlisted" }` to every API that reads or writes user data.
6. THE Web_App SHALL show on `/waitlist` the User's email address, the User's position in the waitlist, and a "Sign out" button.
7. WHEN SIGNUP_CAP is raised above the number of Admitted_Users, THE Signup_Gate SHALL admit Waitlisted_Users in the order they joined, on each one's next sign-in or page request, until the cap is reached.
8. WHEN an email address is added to the Allowlist for an existing Waitlisted_User, THE Signup_Gate SHALL admit that User on the next sign-in or page request.
9. IF two or more first sign-ins happen at the same moment while one place remains under SIGNUP_CAP, THEN THE Signup_Gate SHALL admit exactly one of them and waitlist the others.
10. FOR ALL sequences of first sign-ins, cap values and Allowlist contents, THE Signup_Gate SHALL keep the number of admitted, non-seeded Users that are not on the Allowlist at or below SIGNUP_CAP (invariant, property-tested).
11. THE Signup_Gate SHALL create a Data_Key and a `Personal` workspace for every new User, admitted or waitlisted, in the same transaction as the `user` row.

### Requirement 4: Delete account

**User Story:** As a writer, I want to delete my account and everything in it, so that I stay in control of my writing.

#### Acceptance Criteria

1. THE Web_App SHALL serve an account screen at `/settings/account` that shows the User's email address, the sign-in methods linked to the account, "Sign out" and "Delete my account".
2. WHEN the User chooses "Delete my account", THE Web_App SHALL show `/settings/account/delete`, which states that deletion removes every document, revision, suggestion, profile and setting and cannot be undone.
3. THE Web_App SHALL enable the final "Delete everything" button only after the User types the account's email address exactly.
4. WHEN the User confirms deletion, THE Account_Deleter SHALL delete the User's `user_key` row first, then every row in every User_Data_Table for that User, then every Session and linked account for that User, in one transaction.
5. WHEN the User confirms deletion, THE Account_Deleter SHALL set `user_id` to null on the User's Usage_Event rows.
6. WHEN deletion completes, THE Web_App SHALL clear the Session cookie and redirect to `/account-deleted`, which says "Your account and all your writing are deleted."
7. WHEN deletion completes, THE Account_Deleter SHALL leave zero rows that carry the deleted User's id in any User_Data_Table (checked by a test that enumerates every table).
8. IF deletion fails before the transaction commits, THEN THE Account_Deleter SHALL leave every row of the account unchanged and THE Web_App SHALL show "We couldn't delete your account. Nothing was removed. Try again." on `/settings/account/delete`.
9. IF the confirming request carries a Session for a different User than the account shown, THEN THE Account_Deleter SHALL refuse with HTTP 403 and delete nothing.
10. WHEN a deleted User signs in again with the same email address, THE Signup_Gate SHALL treat the person as a first sign-in with a new User id and a new Data_Key.
11. WHILE a deletion request is in progress, THE Web_App SHALL show the "Delete everything" button in its loading state and ignore further presses.

### Requirement 5: Core data model

**User Story:** As a developer on later specs, I want the core tables in place, so that specs 02–07 build on one data model.

#### Acceptance Criteria

1. THE Data_Layer SHALL add the Auth.js tables needed for Google and email sign-in with database sessions (account, session, verification token), each carrying `user_id` except the verification-token table.
2. THE Data_Layer SHALL keep the existing `document.genre` values `script`, `blog`, `social_post`, `novel_chapter`, `short_story`, `technical`, `email`, with `platform` (`x`, `linkedin`, `instagram`) for social posts, and the nullable `book_id` and `position` so that chapters can belong to a book.
3. THE Data_Layer SHALL keep `revision.origin` with the values `writer`, `show_me`, `write_for_me` and `mixed`.
4. THE Data_Layer SHALL add a `suggestion` table that stores every field of the Suggestion_Contract plus `user_id`, `workspace_id`, a status (`open`, `accepted`, `edited`, `rejected`, `fixed_self`, `stale`), a reject reason, and timestamps, with every Writer_Text field in an Encrypted_Column.
5. THE Data_Layer SHALL add the Global_Registry tables `rule` and `genre_pack`, keyed by rule id and by Genre with version.
6. THE Data_Layer SHALL add a `writer_profile` table in which each update inserts a new row with a version number one higher than the previous version for that User, and SHALL keep earlier versions unchanged.
7. THE Data_Layer SHALL add a `skill_state` table holding one row per User, Rule and Genre with the help level (`1`, `2`, `3`, `mastered`) and the counters the help-level state machine needs.
8. THE Data_Layer SHALL add an `ai_spend_day` table holding reserved and settled micro-dollars per environment, day, route and User.
9. THE Data_Layer SHALL give every new table a UUIDv7 primary key, `timestamptz` times and integer micro-dollar money columns.
10. THE Data_Layer SHALL add the new tables and columns in additive migrations generated by `pnpm db:generate`, with no change to migration `0000`.
11. WHEN a migration runs on a database that already holds the Heavy_User, THE Data_Layer SHALL keep every existing row readable.
12. WHEN the schema changes, THE Data_Layer SHALL regenerate `docs/data-model.md` with `pnpm db:docs` so that the file lists every table, column and Encrypted_Column.

### Requirement 6: Per-user isolation

**User Story:** As a writer, I want my writing reachable only by me, so that no other account can see or change it.

#### Acceptance Criteria

1. THE Scoped_Repository SHALL open a transaction, set `app.user_id` to the User's id with `set_config(..., true)`, and add a `user_id` condition to every query it runs.
2. THE Data_Layer SHALL enable an RLS_Policy on every User_Data_Table, for select, insert, update and delete.
3. THE Web_App, `apps/sync` and `apps/jobs` SHALL connect to Postgres with a role that is not the table owner and does not have `BYPASSRLS`.
4. FOR ALL User_Data_Tables and all Scoped_Repository methods, WHEN User A calls the method, THE Scoped_Repository SHALL return, update or delete none of User B's rows (property-tested by a test that enumerates every Drizzle table with a `user_id` column, so a new table is covered automatically).
5. FOR ALL User_Data_Tables, WHEN a query runs inside a transaction whose `app.user_id` is User A, THE RLS_Policy SHALL return none of User B's rows even when the query omits the `user_id` condition.
6. IF a query on a User_Data_Table runs without `app.user_id` set, THEN THE RLS_Policy SHALL return zero rows and reject writes.
7. WHEN User A requests a document, book, revision or suggestion id that belongs to User B, THE Web_App SHALL respond with HTTP 404, the same response as for an id that does not exist.
8. THE Data_Layer SHALL fail a lint or test check when code outside `packages/db/src/repo` imports a schema table to build a query.
9. THE Scoped_Repository SHALL return only Usage_Event rows whose `user_id` equals the signed-in User, and never rows whose `user_id` is null.
10. THE Scoped_Repository SHALL return lists in pages of at most 50 items, ordered by a stable key, with a cursor for the next page.

### Requirement 7: Encryption at rest

**User Story:** As a writer, I want my writing encrypted in the database, so that a leaked backup or a stolen connection string does not expose it.

#### Acceptance Criteria

1. THE Data_Layer SHALL store every Writer_Text field only in an Encrypted_Column, with no plaintext copy and no index on the plaintext.
2. WHEN the Scoped_Repository writes an Encrypted_Column, THE Scoped_Repository SHALL encrypt the value with the User's Data_Key and the AAD `user_id|table|column|row_id`.
3. WHEN the Scoped_Repository reads an Encrypted_Column, THE Scoped_Repository SHALL decrypt the value with the User's Data_Key and the same AAD.
4. FOR ALL Writer_Text values and rows, writing through the Scoped_Repository then reading back SHALL return the original value (round-trip property).
5. IF a ciphertext is copied to another row, column or User, THEN THE Scoped_Repository SHALL fail with a `DecryptError` that contains no ciphertext or plaintext.
6. WHERE the environment is `staging` or `production`, THE Web_App, `apps/sync` and `apps/jobs` SHALL wrap and unwrap Data_Keys with the Cloud KMS Key_Wrapper.
7. IF a service starts in `staging` or `production` configured with `LocalKeyWrapper`, THEN THE service SHALL stop at startup with the message "LocalKeyWrapper is for local development only".
8. THE Key_Wrapper SHALL record the key-encryption-key version on every `user_key` row and SHALL unwrap a Data_Key wrapped under any version that is still enabled.
9. IF Cloud KMS is unavailable when a request needs a Data_Key, THEN THE Web_App SHALL respond with HTTP 503 and `{ "error": "keys_unavailable" }`, and the page SHALL show "We can't open your writing right now. Your work is safe. Try again in a minute."
10. WHILE a request is being handled, THE Scoped_Repository SHALL unwrap the User's Data_Key at most once and SHALL hold the unwrapped key only in memory for that request.

### Requirement 8: A first screen that reads real data

**User Story:** As a developer, I want a minimal signed-in page that lists the User's documents through the Scoped_Repository, so that auth, isolation and decryption are proven end to end before spec 02 builds the designed library.

#### Acceptance Criteria

1. WHEN an Admitted_User opens `/write`, THE Web_App SHALL show the first page of the User's documents, newest first, with each decrypted title, its Genre and its last-changed time.
2. WHILE the document list is loading, THE Web_App SHALL show a loading state composed from the design tokens.
3. WHEN the User has no documents, THE Web_App SHALL show "Your first draft starts here".
4. IF the document list fails to load, THEN THE Web_App SHALL show "We couldn't load your drafts. Your work is safe. Try again." with a "Try again" button.
5. WHEN the User asks for the next page, THE Web_App SHALL put the cursor in the URL so that reload and back keep the same page.
6. THE Web_App SHALL render `/sign-in`, `/sign-in/check-email`, `/waitlist`, `/write`, `/settings/account`, `/settings/account/delete` and `/account-deleted` at 375 px and 1440 px wide with `scrollWidth` no greater than `innerWidth` (checked by Playwright).
7. THE Web_App SHALL use only the colours, sizes, fonts, radii and shadows from `docs/design/tokens.css` on these screens, with touch targets of at least 44 px and a visible focus outline on every interactive element.

### Requirement 9: Rubric as data

**User Story:** As the product owner, I want every rule in one data file in our own words, so that every check, lesson and explanation comes from one place.

#### Acceptance Criteria

1. THE Rubric SHALL give each Rule an `id`, `title`, `category` (`idea`, `specificity`, `repetition`, `reader`, `readability`, `correctness`), `means`, `signs`, `explain`, `lesson`, `core`, `esl` and at least one before-and-after example.
2. THE Rubric SHALL hold at least 2 active Rules in each of the six categories.
3. THE Rubric SHALL hold at least 12 active Rules marked `esl: true` that cover grammar and usage mistakes common among writers whose first language isn't English, including articles, prepositions, tense agreement, subject-verb agreement, countable and uncountable nouns, and word-order in questions.
4. WHEN `pnpm test:rubric` runs, THE Rubric_Loader SHALL validate the Rubric against its Zod schema and fail with the file path, the rule index and the field name of each error.
5. IF two Rules share an id, THEN THE Rubric_Loader SHALL fail with the message `duplicate rule id "<id>"`.
6. IF a category has no active Rule, THEN THE Rubric_Loader SHALL fail with the message `no active rule in category "<category>"`.
7. WHEN a Rule is retired, THE Rubric SHALL keep the Rule with `retired: true`, and THE Rubric_Loader SHALL fail if a Rule id present in the previous committed version of the Rubric is missing.
8. IF a `lesson` contains a placeholder other than `{quote}`, THEN THE Rubric_Loader SHALL fail with the Rule id and the unknown placeholder.
9. THE Rubric SHALL hold only text written for Inkwise in its own words, confirmed by the product owner's review of every new or changed Rule at the CHECKPOINT.

### Requirement 10: Genre packs and the Global_Registry

**User Story:** As a developer on spec 03a, I want a validated starter pack for every Genre and the rubric in the database, so that reviews can reference rules and packs by id.

#### Acceptance Criteria

1. THE Data_Layer SHALL provide one Genre_Pack file for each of the seven Genres, each referencing only Rule ids that exist in the Rubric.
2. IF a Genre_Pack references a Rule id that is not in the Rubric, THEN THE Rubric_Loader SHALL fail with the Genre and the unknown Rule id.
3. IF a Genre_Pack references a retired Rule, THEN THE Rubric_Loader SHALL fail with the Genre and the retired Rule id.
4. THE `social_post` Genre_Pack SHALL hold the character limits 280 for X, 3,000 for LinkedIn and 2,200 for Instagram captions, and the `script` Genre_Pack SHALL hold a words-per-minute value for spoken-time estimates.
5. WHEN Registry_Sync runs, THE Registry_Sync SHALL write every Rule and Genre_Pack version into the Global_Registry tables.
6. WHEN Registry_Sync runs twice on unchanged files, THE Registry_Sync SHALL leave the Global_Registry tables identical to the result of one run (idempotence).
7. THE Rubric_Loader SHALL compute a content hash of the Rubric and each Genre_Pack, and the prompt version string SHALL change when that hash changes.
8. FOR ALL valid Rubric and Genre_Pack values, serialising to YAML then parsing with the Rubric_Loader SHALL produce an equal value (round-trip property).

### Requirement 11: The Suggestion contract

**User Story:** As a developer on specs 03–06, I want one fixed shape for every suggestion, so that the editor, the extension and the MCP server all read the same thing.

#### Acceptance Criteria

1. THE Suggestion_Contract SHALL define a Suggestion with: `id`, `document_id`, `revision_id`, the text range (`anchor_from`, `anchor_to`, `quote`, `occurrence`, `quote_hash`), `rule_id`, `category`, `severity`, the explanation (`what_is_wrong`, `pointer`), an optional `rewrite`, `help_level`, optional `evidence`, `model` and `prompt_version`.
2. THE Suggestion_Contract SHALL define a review response that carries a list of Suggestions and a status of `ok`, `will_retry`, `blocked` or `over_budget`, with the user-facing copy "Suggestions will retry" for `will_retry` and "Inkwise can't review this passage" for `blocked`.
3. THE file `docs/contracts/suggestion.md` SHALL describe every field, its type, its limits and an example, and a test SHALL fail when a field exists in the Zod schema and not in the document or the reverse.
4. FOR ALL valid Suggestions, serialising to JSON then parsing with the Suggestion_Contract schema SHALL produce an equal Suggestion (round-trip property).
5. WHEN a model returns a candidate Suggestion whose `quote` does not occur in the reviewed text at least `occurrence` times, THE Suggestion_Contract's acceptance function SHALL drop the candidate.
6. WHEN a model returns a candidate Suggestion whose `rule_id` is not an active Rule, THE Suggestion_Contract's acceptance function SHALL drop the candidate.
7. FOR ALL reviewed texts and candidate lists, every Suggestion kept by the acceptance function SHALL have a `quote` that is a substring of the reviewed text and a known `rule_id` (invariant, property-tested).
8. IF a payload has a field not in the Suggestion_Contract, THEN THE Suggestion_Contract schema SHALL reject the payload.

### Requirement 12: Shared document schema

**User Story:** As a developer on spec 02, I want one ProseMirror schema shared by the editor, the sync server and the seed script, so that a document means the same thing everywhere.

#### Acceptance Criteria

1. THE Doc_Schema SHALL define the nodes doc, paragraph, heading (levels 1 to 3), blockquote, bullet list, ordered list, list item, hard break and text, and the marks bold, italic, link and `inkwiseOrigin` (`show_me` or `write_for_me`).
2. THE Doc_Schema SHALL import nothing from `window`, the DOM, `@inkwise/ai` or `@inkwise/db`.
3. FOR ALL documents valid under the Doc_Schema, converting to a Yjs document then back to ProseMirror JSON SHALL produce an equal document (round-trip property).
4. FOR ALL documents valid under the Doc_Schema, the word count function SHALL return the same number for a document and for its Yjs round trip.
5. IF ProseMirror JSON contains a node or mark not in the Doc_Schema, THEN THE Doc_Schema validator SHALL reject the JSON with the name of the unknown node or mark.
6. IF a link mark carries an `href` whose scheme is not `http`, `https` or `mailto`, THEN THE Doc_Schema validator SHALL reject the mark.
7. THE Seed_Script SHALL build every seeded revision state with the Doc_Schema.

### Requirement 13: AI gateway completion

**User Story:** As a developer, I want every AI call to go through one gateway that handles streaming, retries, caching, structured output, refusals and cost, so that no route reimplements them and spend stays capped.

#### Acceptance Criteria

1. THE Gateway SHALL be the only module that imports `@google/genai` or any other model provider SDK, and a lint rule SHALL fail the Gate on any other import.
2. THE Gateway SHALL offer a streaming call that delivers each element of a structured array to the caller as soon as that element is complete and valid under the route's Zod schema.
3. WHEN a caller cancels a streaming call, THE Gateway SHALL abort the provider request and write one Usage_Event with status `cancelled` and the tokens reported up to that point.
4. THE Gateway SHALL pass the system part, the rubric slice and the genre pack before the per-request parts in every request, so that the provider's implicit prefix cache can match.
5. THE Gateway SHALL set the thinking level explicitly on every call and SHALL reject a level that the Model_Registry does not list for the model.
6. IF the provider returns HTTP 429 or 5xx, THEN THE Gateway SHALL retry with jittered backoff while time remains within the route's timeout.
7. IF the provider stays unavailable until the route's timeout, THEN THE Gateway SHALL return a retryable `ProviderUnavailableError` within the timeout plus 500 ms, so that the caller can show "Suggestions will retry".
8. IF the provider blocks a response for safety, THEN THE Gateway SHALL return status `blocked`, which is not an error.
9. IF a response fails the route's Zod schema twice, THEN THE Gateway SHALL return status `invalid_output`.
10. IF a call could exceed the daily cap for the environment, the route or the User, THEN THE Gateway SHALL refuse the call with `BudgetExceededError` before calling the provider.
11. WHEN a caller requests a model that is not in the Model_Registry, THE Gateway SHALL throw `UnknownModelError` before calling the provider.
12. WHERE a route lets the User choose the model, THE Gateway SHALL accept only models whose `offeredFor` entry exists for that route.
13. THE Gateway SHALL read provider API keys only from environment variables loaded from Secret Manager (deployed) or `.env.local` (local), and a build check SHALL fail when a key name or key value appears in a client bundle.

### Requirement 14: Usage metering

**User Story:** As the product owner, I want a record of every AI call, so that I can see cost per route, per model and per user, and check the cache hit rate.

#### Acceptance Criteria

1. WHEN a Gateway call ends with any status (`ok`, `invalid_output`, `blocked`, `provider_error`, `timeout`, `budget_exceeded`, `cancelled`), THE Gateway SHALL write exactly one Usage_Event.
2. THE Usage_Event SHALL record environment, route, User id (or null), model, prompt version, input tokens, cached tokens, output tokens, thinking tokens, cost in micro-dollars, latency in milliseconds, attempts and status.
3. THE Usage_Event SHALL contain no prompt text, no response text and no Writer_Text.
4. WHERE the environment is `staging` or `production`, THE Gateway SHALL write Usage_Events to the `usage_event` table.
5. FOR ALL token counts and Model_Registry prices, the cost function SHALL return a non-negative integer number of micro-dollars, and the cost SHALL not decrease when any token count increases (metamorphic property).
6. IF writing a Usage_Event fails, THEN THE Gateway SHALL retry the write up to 3 times and then report the failure to Sentry with route, model and status only.
7. THE Data_Layer SHALL provide a query that returns, for one day and one environment, the cost, call count and cached-token share per route and per model.

### Requirement 15: Budget store shared across instances

**User Story:** As the product owner, I want the daily AI caps to hold across every Cloud Run instance, so that a traffic spike cannot overspend.

#### Acceptance Criteria

1. WHERE the environment is `staging` or `production`, THE Budget_Store SHALL keep reservations and settled spend in the `ai_spend_day` table.
2. WHEN the Gateway reserves spend, THE Budget_Store SHALL reserve the worst-case cost atomically against the environment, route and User caps for the current UTC day.
3. WHEN a call ends, THE Budget_Store SHALL replace the reservation with the real cost.
4. FOR ALL sequences of concurrent reservations and settlements, THE Budget_Store SHALL keep settled plus reserved spend at or below each cap (invariant, property-tested against Postgres).
5. IF the process holding a reservation stops before settling, THEN THE Budget_Store SHALL release the reservation after 10 minutes.
6. WHEN the UTC day changes, THE Budget_Store SHALL start the new day's caps at zero spend.

### Requirement 16: Eval harness and sample eval

**User Story:** As the product owner, I want a single command that runs an eval 3 times and writes pass rates, cost and latency, so that every AI judgement is checked before it reaches users.

#### Acceptance Criteria

1. WHEN `pnpm eval <name>` runs, THE Eval_Harness SHALL run every item of `evals/<name>/dataset.jsonl` 3 times against the route and write `docs/evals/<name>/<YYYY-MM-DD>.md` with the pass rate per metric, cost, p50 and p95 latency, prompt version and model.
2. WHEN `pnpm eval <name> --smoke` runs, THE Eval_Harness SHALL run the first 10 items once.
3. WHEN the `grammar-sample` eval runs in full, THE Eval_Harness SHALL report recall of at least 90% as the mean of 3 runs and an injection pass rate of 100% on every run.
4. IF any threshold fails, THEN THE Eval_Harness SHALL exit with code 1 and mark the metric FAIL in the result file.
5. WHEN an item's input, the prompt version, the model and the run index are unchanged, THE Eval_Harness SHALL take that item's result from the cache and report it as cached.
6. THE Eval_Harness SHALL write no item text to the console or to logs.
7. THE Eval_Harness SHALL run in environment `eval` with that environment's daily cap.

### Requirement 17: Seed data

**User Story:** As a developer, I want a heavy seeded user on local and staging, so that performance and real-world states can be checked before real users arrive.

#### Acceptance Criteria

1. WHEN `pnpm seed` runs, THE Seed_Script SHALL create the Heavy_User with 300 documents, a book whose chapters total 60,000 words, and 3 months of revisions and Usage_Events.
2. WHEN `pnpm seed` runs, THE Seed_Script SHALL also create, for the Heavy_User, suggestions in every status, at least 3 `writer_profile` versions and `skill_state` rows across at least 3 Genres.
3. THE Seed_Script SHALL write every Writer_Text field through `@inkwise/core/crypto`.
4. WHEN `pnpm seed` runs twice, THE Seed_Script SHALL leave one Heavy_User and the same row counts as one run, and SHALL change no other User's rows.
5. IF `pnpm seed` targets a database whose environment is `production`, THEN THE Seed_Script SHALL stop before writing with the message "Seeding production is not allowed".
6. THE Seed_Script SHALL mark seeded Users with `seeded = true` so that the Signup_Gate does not count them toward SIGNUP_CAP.

### Requirement 18: Performance budgets for the foundation

**User Story:** As a writer, I want the foundation to be fast enough that the editor and suggestions can meet their budgets later.

#### Acceptance Criteria

1. WHEN the Heavy_User opens `/write` on Staging, THE Web_App SHALL return the first page of 50 decrypted titles with a server time under 500 ms at p95 over 20 requests.
2. THE Scoped_Repository SHALL decrypt 50 titles in under 50 ms on the Web_App's Cloud Run instance size.
3. THE Scoped_Repository SHALL load and decrypt the latest revision state of a 10,000-word seeded document in under 300 ms at p95 on Staging, leaving room for spec 02's 1 s open budget.
4. THE Gateway SHALL add under 50 ms at p95 to each call beyond the provider's own latency, measured from the Usage_Event latency and the provider's response time.

### Requirement 19: No Writer_Text in logs, errors or analytics

**User Story:** As a writer, I want my drafts kept out of logs and error reports, so that my writing stays private even when something breaks.

#### Acceptance Criteria

1. THE Logger SHALL accept only structured fields from an allowed list (ids, counts, statuses, durations, route names, error codes) and SHALL drop any other field.
2. WHEN an error contains Writer_Text in its message, THE Web_App, `apps/sync` and `apps/jobs` SHALL report the error to Sentry with the message replaced by the error class and code.
3. FOR ALL flows in this spec (sign-in, waitlist, document list, account deletion, every Gateway status, decryption failure, Seed_Script), WHEN a canary string is placed in every Writer_Text field, THE test SHALL find the canary in no captured log line and no captured Sentry event.
4. THE Web_App SHALL send no Writer_Text and no email address to any analytics service.

### Requirement 20: Gates, CI and Staging

**User Story:** As the product owner, I want every push checked and Staging running the real stack, so that I can try each checkpoint myself.

#### Acceptance Criteria

1. WHEN code is pushed, THE GitHub Actions workflow SHALL run the Gate and fail the run at the first failing step.
2. THE Gate SHALL include the isolation test, the rubric tests, the Suggestion_Contract tests, the Doc_Schema tests and the Playwright checks for the screens in Requirement 8.
3. WHEN `scripts/deploy-staging.sh` runs, THE deploy SHALL apply pending migrations to the Neon `staging` branch, run Registry_Sync, and deploy `apps/web`, `apps/sync` and `apps/jobs` to Cloud Run in asia-southeast1.
4. WHEN the deploy completes, THE Staging Web_App SHALL let a person sign in with Google and with a Magic_Link, see `/write`, sign out and delete the account.
5. THE deploy SHALL read every secret (database URL, Gemini key, Auth.js secret, Google OAuth credentials, Resend key, Sentry DSN, KMS key name) from Secret Manager.
6. IF `gcloud config get account` or `gcloud config get project` does not match `INKWISE_GCP_ACCOUNT` or `INKWISE_GCP_PROJECT`, THEN THE deploy SHALL stop before running any other gcloud command.

### Requirement 21: End-to-end journey

**User Story:** As the product owner, I want one automated test of the spec's main journey, so that the foundation is proven working as a whole.

#### Acceptance Criteria

1. THE Playwright suite SHALL run a journey that signs up a new person with a Magic_Link (captured from a test mail sink), lands on `/write` with the empty state, signs out, signs in again, deletes the account, and confirms that the person's rows are gone.
2. THE Playwright suite SHALL run a journey in which a person signs in past SIGNUP_CAP, sees `/waitlist`, and is admitted after the cap is raised.
3. THE Playwright suite SHALL run both journeys at 375 px and 1440 px wide.
