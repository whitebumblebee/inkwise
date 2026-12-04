# Design Document: 01 Foundation

## Overview

Spec 01 finishes the foundation that Session 0 started. It adds accounts (Auth.js v5 with
Google and Resend magic links, database sessions), the signup cap and waitlist, account
deletion, the rest of the core data model, per-user isolation in two layers (the scoped
repository and Postgres row-level security under a non-owner role), Cloud KMS key wrapping,
the full rubric and genre packs with a committed rule-id lock, the final Suggestion contract,
the shared ProseMirror document schema, gateway streaming and cancellation, a Postgres
budget store and usage sink, a text-free logger, seed rows for the new tables, and a staging
deploy that runs the real auth stack.

Everything here extends code that already exists. The table below names what is reused and
what changes.

| Area          | Existing code (read for this design)                                                                                      | Change in spec 01                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Schema        | `packages/db/src/schema/{identity,writing,usage,columns}.ts`, migration `0000_cloudy_the_fallen.sql`                      | New tables, policies on every table, migrations `0001` (generated) and `0002` (custom: role, grants, FORCE RLS)  |
| Migrate       | `packages/db/src/migrate.ts` reads `DATABASE_URL`                                                                         | Reads `DATABASE_URL_MIGRATE` only; then runs Registry_Sync                                                       |
| Seed          | `packages/db/src/seed/{run,heavy,cli}.ts`, `LocalKeyWrapper`, `SEED_CONFIRM_PRODUCTION` escape hatch                      | Seeds new tables; builds states with the Doc_Schema; KMS wrapper on staging; production refused with no override |
| Crypto        | `packages/core/src/crypto/index.ts` (`KeyWrapper`, `LocalKeyWrapper`, `encrypt`/`decrypt`, `DecryptError`)                | `KmsKeyWrapper`, `assertKeyWrapperAllowed`, quote-hash key derivation                                            |
| Rubric        | `packages/core/src/rubric/{schema,load}.ts`, `rubric/rules.yaml` (6 sample rules), no `genres/` yet                       | Full rules, 7 genre packs, `rubric/rules.lock.json`, new loader checks, hash over rules and packs                |
| Contract      | `packages/core/src/contracts/suggestion.ts` (draft)                                                                       | `ReviewResponse`, status copy, `docs/contracts/suggestion.md` plus a doc-sync test                               |
| Gateway       | `packages/ai/src/{gateway,budget,cost,models,provider}.ts`, `providers/gemini.ts`                                         | `stream()`, cancellation, ordered prompt parts, typed errors, `offeredFor` check, `provider_ms`                  |
| Budget/usage  | `MemoryBudgetStore`, in-memory usage sink in `evals/src/cli.ts`                                                           | `PgBudgetStore`, `PgUsageSink` in `packages/db/src/repo`                                                         |
| Observability | `packages/core/src/observability/sentry.ts` (`scrubEvent`, all data collection off)                                       | Exception messages replaced by class and code; allow-list logger                                                 |
| Web           | `apps/web` has `/`, `/api/healthz`, Sentry, tokens                                                                        | Auth, `proxy.ts`, seven screens, two JSON APIs                                                                   |
| Deploy        | `scripts/deploy-staging.sh`, `scripts/gcp-bootstrap.sh`, `scripts/lib/guard-gcloud.sh`, `infra/docker/migrate.Dockerfile` | Two database secrets, auth secrets and env, `AUTH_URL` pinning, seed and perf jobs                               |
| CI            | `.github/workflows/ci.yml` runs `pnpm gate` with no database                                                              | A Postgres service container, a CI-only app role, the gate against real Postgres                                 |

### Decisions taken in this design

1. **A custom Auth.js adapter instead of `@auth/drizzle-adapter`.** The `user` table already
   exists with a uuid id and a required `user_id` column, and a first sign-in must run the
   Signup_Gate, create the Data_Key and the `Personal` workspace in one transaction. Every
   adapter query must also run inside a transaction that sets an RLS context. The stock
   adapter takes a bare Drizzle instance and issues its own queries, so it can do neither.
   The adapter interface is about a dozen methods; we implement the ones that database
   sessions, Google and email need. The queries live in `packages/db/src/repo/auth.ts`.
2. **Two database roles per environment.** The owner role runs migrations, Registry_Sync and
   the seed. The non-owner `inkwise_app` role is the only role web, sync and jobs use. On
   Neon the owner belongs to `neon_superuser`, which has `BYPASSRLS`. `FORCE ROW LEVEL
SECURITY` does not apply to a role with `BYPASSRLS`, so RLS only works as a second layer
   if the runtime role is not the owner. Details are under "Database roles and RLS" below.
3. **Two RLS contexts.** The user context is `app.user_id`, set by `db.forUser(userId)`. A
   small system context `app.system` (`auth`, `budget` or `usage`) covers the reads that
   cannot belong to one user: finding a session by token, counting admitted users,
   reserving the shared daily budget, writing usage rows. Only three repository files may
   open a system context, and a test enforces that.
4. **The rule-id lock is a committed file** (`rubric/rules.lock.json`), not git history, so
   shallow CI clones work.
5. **The Doc_Schema writes the y-prosemirror format itself.** Runtime code in
   `packages/core/src/doc` imports only `prosemirror-model` and `yjs`, so Requirement 12.2
   holds because `y-prosemirror` pulls in `prosemirror-view`. A property test compares our
   converter with `y-prosemirror` (a dev dependency used only in that test) on generated
   documents.
6. **Streaming parses the JSON array incrementally** with a small scanner in
   `packages/ai/src/stream-json.ts`. It needs no new dependency, and a round-trip property
   tests it against arbitrary chunk splits.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[Next.js pages<br/>sign-in, waitlist, write, settings]
  end
  subgraph CloudRun[Cloud Run asia-southeast1]
    PX[proxy.ts<br/>session + waitlist redirect]
    WEB[apps/web server<br/>Auth.js, API handlers]
    SYNC[apps/sync]
    JOBS[apps/jobs]
    MIG[Job: inkwise-migrate-staging<br/>migrate + Registry_Sync]
    SEED[Job: inkwise-seed-staging]
    PERF[Job: inkwise-perf-staging]
  end
  subgraph Packages
    DB["@inkwise/db<br/>db.forUser / db.system<br/>repo/*"]
    AI["@inkwise/ai<br/>Gateway run/stream"]
    CORE["@inkwise/core<br/>crypto, rubric, contracts, doc, logger"]
  end
  NEON[(Neon Postgres<br/>staging branch<br/>RLS forced)]
  KMS[Cloud KMS<br/>staging-dek-wrap]
  GEM[Gemini API]
  RES[Resend]
  SM[Secret Manager]

  UI --> PX --> WEB
  WEB --> DB
  WEB --> AI
  SYNC --> DB
  JOBS --> DB
  AI --> GEM
  AI -. budget + usage .-> DB
  WEB --> RES
  DB -- inkwise_app role, pooled --> NEON
  MIG -- owner role, direct --> NEON
  SEED -- owner role, direct --> NEON
  DB --> KMS
  SM -. secrets at deploy .-> CloudRun
  DB --> CORE
  AI --> CORE
```

### Request path for a signed-in page

```mermaid
sequenceDiagram
  participant B as Browser
  participant P as proxy.ts
  participant A as Auth.js (custom adapter)
  participant R as db.system('auth')
  participant U as db.forUser(id)
  participant K as KeyWrapper (KMS)
  B->>P: GET /write?cursor=...
  P->>A: auth() reads session cookie
  A->>R: getSessionAndUser(sha256(token))
  R-->>A: session + user (waitlisted?)
  alt no cookie
    P-->>B: 302 /sign-in?next=/write
  else cookie but no valid session
    P-->>B: 302 /sign-in?reason=expired&next=/write
  else waitlisted
    P->>R: admitIfRoom(userId) under advisory lock
    P-->>B: rewrite to /waitlist (if still waitlisted)
  else admitted
    P-->>B: continue
    B->>U: page renders listDocuments(cursor)
    U->>K: unwrap DEK once per request
    U-->>B: 50 decrypted titles
  end
```

### Package boundaries (unchanged rules from structure steering)

- `packages/core` imports nothing from `ai` or `db`. New code there: `crypto/kms.ts`
  (KmsKeyWrapper; `@google-cloud/kms` is imported only here), `rubric/lock.ts`,
  `contracts/review.ts`, `doc/*`, `observability/logger.ts`, `auth/next-path.ts`,
  `signup/gate.ts` (pure decisions).
- `packages/ai` stays the only importer of a provider SDK. It does not import `db`; the
  Postgres budget store and usage sink in `db` satisfy the gateway's interfaces
  structurally, and the composition root (`apps/web/src/server/ai.ts`) typechecks them.
- `packages/db` holds every query in `src/repo/*`. Apps import `@inkwise/db` repositories
  only. A lint rule (`no-restricted-imports` on `@inkwise/db/schema` and `drizzle-orm`
  outside `packages/db`) and a test that greps for schema-table imports enforce
  Requirement 6.8.
- `apps/web/src/server/auth/*` wires Auth.js to `repo/auth.ts`.

## Components and Interfaces

### 1. Database roles and RLS (Requirements 6.1–6.6, 6.9, 7.1)

#### Roles

| Role                                                        | Who uses it                                                              | Attributes                                                                                    | Privileges                                                                                                                                                                                                                                                |
| ----------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner (`neondb_owner` on Neon, `postgres` in Docker and CI) | Migrate job, Registry_Sync, seed job, the product owner's one-time setup | Owns every table. On Neon it belongs to `neon_superuser` (`BYPASSRLS`, `CREATEROLE`)          | DDL, policies, grants                                                                                                                                                                                                                                     |
| `inkwise_app`                                               | `apps/web`, `apps/sync`, `apps/jobs`, `scripts/perf`                     | `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT NOREPLICATION`; owns nothing | `USAGE` on schema `public`; `SELECT, INSERT, UPDATE, DELETE` on user tables; `SELECT` only on `rule` and `genre_pack`; no `UPDATE` on `writer_profile`; `USAGE, SELECT` on sequences; no `TRUNCATE` (TRUNCATE ignores RLS); no access to schema `drizzle` |

The role is created with SQL, not with the Neon console or `neon roles create`. Neon's
documentation says roles made through the console, API or CLI (without `--access`) join
`neon_superuser` and inherit `BYPASSRLS`. Roles made with SQL only get the privileges we
grant ([Neon: Manage roles](https://neon.com/docs/manage/roles)).

#### Connection strings and where each is used

| Variable               | Role                                      | Neon host                                               | Used by                                                                                                  |
| ---------------------- | ----------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`         | `inkwise_app`                             | pooled (`-pooler` host, PgBouncer transaction mode)     | web, sync, jobs, perf job, Playwright server                                                             |
| `DATABASE_URL_MIGRATE` | owner                                     | direct (no `-pooler`; migrations need session features) | `pnpm db:migrate`, `pnpm registry:sync`, `pnpm seed`, migrate and seed jobs, `scripts/setup-db-roles.sh` |
| `DATABASE_URL_TEST`    | owner (tests then `SET ROLE inkwise_app`) | local Docker or the CI service                          | isolation, budget and RLS tests; unset means PGlite                                                      |

`packages/db/src/migrate.ts` and the seed CLI read `DATABASE_URL_MIGRATE` and exit with
`DATABASE_URL_MIGRATE is not set` when it is missing. They never fall back to
`DATABASE_URL`. `packages/db/src/client.ts` (the runtime pool) reads `DATABASE_URL` only.

#### Startup role guard (Requirement 6.3)

`packages/db/src/client.ts` exports `assertRuntimeRole(pool, env)`. Web, sync and jobs call
it at startup. It runs:

```sql
select r.rolsuper, r.rolbypassrls,
       exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
               where n.nspname = 'public' and c.relowner = r.oid) as owns_tables
from pg_roles r where r.rolname = current_user;
```

If any of the three is true and `INKWISE_ENV` is `staging` or `production`, the service
exits with `DATABASE_URL must use the inkwise_app role (no owner, no BYPASSRLS)`. In
`local` it logs a warning and continues, so a developer who hasn't run the role setup can
still work. The Playwright server and CI always use the app role.

#### Policies

Every table that has a `user_id` column gets RLS enabled and forced, and these policies.
They are defined in the Drizzle schema with `pgPolicy` so drizzle-kit tracks them
([Drizzle RLS, 0.36+ API in 0.45](https://github.com/drizzle-team/drizzle-orm/blob/0.45.4/changelogs/drizzle-orm/0.36.0.md)):

```ts
// packages/db/src/schema/rls.ts
const me = sql`nullif(current_setting('app.user_id', true), '')::uuid`;
export const ownRows = (name: string, userId: AnyPgColumn) =>
  pgPolicy(`${name}_own`, {
    as: "permissive",
    for: "all",
    to: "public",
    using: sql`${userId} = ${me}`,
    withCheck: sql`${userId} = ${me}`,
  });
export const systemRows = (
  name: string,
  purpose: "auth" | "budget" | "usage",
  forCmd: "all" | "select" | "insert" = "all",
) =>
  pgPolicy(`${name}_system_${purpose}_${forCmd}`, {
    as: "permissive",
    for: forCmd,
    to: "public",
    using: sql`current_setting('app.system', true) = ${sql.raw(`'${purpose}'`)}`,
    withCheck: sql`current_setting('app.system', true) = ${sql.raw(`'${purpose}'`)}`,
  });
```

(`purpose` comes from a closed union in code, never from input.)

`nullif(..., '')::uuid` means that when `app.user_id` is not set, the comparison is with
null, so no row matches and every write fails its `WITH CHECK` (Requirement 6.6).

| Table                                                                         | Own-rows policy                                                    | System policies                     |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------- |
| `user`                                                                        | yes (`user_id = id`)                                               | `auth` (all)                        |
| `account`, `session`                                                          | yes                                                                | `auth` (all)                        |
| `verification_token`                                                          | no `user_id` (Auth.js)                                             | `auth` (all)                        |
| `user_key`, `workspace`                                                       | yes                                                                | `auth` (insert only; first sign-in) |
| `book`, `document`, `revision`, `suggestion`, `writer_profile`, `skill_state` | yes                                                                | none                                |
| `usage_event`                                                                 | select own; update own only to set `user_id = null` (deletion)     | `usage` (insert, select)            |
| `ai_spend_day`, `ai_spend_reservation`                                        | select and delete own (deletion)                                   | `budget` (all)                      |
| `rule`, `genre_pack`                                                          | no RLS (Global_Registry, no user data); app role has `SELECT` only | none                                |

Policy expressions for `usage_event` select and update are
`user_id is not null and user_id = me` (Requirement 6.9 never returns null-user rows).

#### Migration `0002_roles_grants_force_rls.sql` (custom, `drizzle-kit generate --custom`)

```sql
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inkwise_app') THEN
    CREATE ROLE inkwise_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO inkwise_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO inkwise_app;
REVOKE INSERT, UPDATE, DELETE ON "rule", "genre_pack" FROM inkwise_app;
REVOKE UPDATE ON "writer_profile" FROM inkwise_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO inkwise_app;
-- Tables the owner creates later get the same grants (the migrating role is the owner).
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO inkwise_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO inkwise_app;
ALTER TABLE "user" ENABLE ROW LEVEL SECURITY;  ALTER TABLE "user" FORCE ROW LEVEL SECURITY;
-- ... the same ENABLE + FORCE pair for every table with user_id, and verification_token.
```

The migration creates the role `NOLOGIN` if it is missing, so CI and fresh databases work.
It never contains a password. If the product owner already created the role with a
password (the one-time steps below), the `IF NOT EXISTS` skips creation. `FORCE` makes the
policies apply to a non-`BYPASSRLS` table owner too: the `postgres` owner in plain
Postgres is a superuser and bypasses anyway, and the Neon owner has `BYPASSRLS`. That is why
the runtime must use `inkwise_app`. A table added by a later spec gets its policies from
the schema helpers and its grants from the default privileges. Its `FORCE` line needs a
custom migration, and the isolation test fails until that line exists.

#### `db.forUser` and `db.system`

```ts
// packages/db/src/repo/scope.ts
export interface Db {
  forUser<T>(
    userId: string,
    fn: (repo: UserRepo) => Promise<T>,
    opts?: { keys: KeySource },
  ): Promise<T>;
}
// internal, imported only by repo/auth.ts, repo/budget.ts, repo/usage.ts
export async function withSystem<T>(
  pool,
  purpose: "auth" | "budget" | "usage",
  fn: (tx) => Promise<T>,
): Promise<T>;
```

`forUser` opens a transaction on the pooled connection and runs
`select set_config('app.user_id', $1, true)` as its first statement (the `true` makes it
transaction-local, which is safe under PgBouncer transaction mode, per
[Neon connection pooling](https://neon.com/docs/connect/connection-pooling)). It then hands
the callback a `UserRepo` whose methods all add `where user_id = $userId` (Requirement 6.1).
`withSystem` runs `set_config('app.system', $purpose, true)` the same way. Neither sets
session-level state. A test (`scope.test.ts`) greps the source tree and fails when
`app.system` or `withSystem` appears outside those three repository files.

`UserRepo` methods in this spec: `documents.list({ cursor, limit ≤ 50 })`,
`documents.get(id)`, `revisions.latest(documentId)`, `books.get(id)`, `suggestions.get(id)`,
`suggestions.listForRevision(revisionId, cursor)`, `profiles.latest()`, `profiles.insert(...)`,
`skillStates.list(cursor)`, `skillStates.upsert(...)`, `usage.list(cursor)`,
`account.summary()`, `account.deleteEverything()`. Every list method returns
`{ items, nextCursor }` with at most 50 items ordered by `(updated_at desc, id desc)` or
`(created_at desc, id desc)` (Requirement 6.10). A `get` for another user's id returns
`null`, and the API answers 404 the same way as for a missing id (Requirement 6.7).

### 2. Encryption at rest (Requirement 7)

- **Data_Key per request.** `forUser` takes a `KeySource` that unwraps the user's
  `user_key.wrapped_dek` the first time a method needs it and keeps the 32-byte key in a
  closure for that request only (Requirement 7.10). In React server components the
  `KeySource` is built with `React.cache()` so one request shares it; nothing is cached
  across requests. The buffer is zero-filled (`dek.fill(0)`) when the request's scope
  finishes.
- **Field codec.** `repo/codec.ts` maps every `_enc` column to its AAD
  `user_id|table|column|row_id` and calls `encrypt` and `decryptText` from
  `@inkwise/core/crypto` (Requirements 7.2, 7.3). Writer_Text fields are typed as `string`
  in repository inputs and outputs and as `Buffer` only in the schema, so a plaintext write
  to an `_enc` column fails typecheck.
- **KmsKeyWrapper** (`packages/core/src/crypto/kms.ts`), using `@google-cloud/kms`
  `KeyManagementServiceClient.encrypt` / `decrypt` (checked: the request takes `name`,
  `plaintext`, optional `additionalAuthenticatedData`; the encrypt response's `name` is the
  CryptoKeyVersion used; decrypt takes the CryptoKey name and the server picks the version).
  - `wrap(dek)` sends the CryptoKey name, the DEK and the AAD `user_key|<userId>`, verifies
    `ciphertextCrc32c`, and returns `{ wrapped, keyVersion }` where `keyVersion` is parsed
    from the trailing `/cryptoKeyVersions/<n>` of the response `name` (Requirement 7.8).
    The current `KeyWrapper.wrap(dek): Promise<Buffer>` signature changes to take
    `{ userId }` and return `{ wrapped, keyVersion }`. `LocalKeyWrapper` and the seed are
    updated to match.
  - `unwrap(wrapped, keyVersion, { userId })` calls decrypt with the CryptoKey name. KMS
    accepts any enabled version, so a rotated key still unwraps old rows.
  - Network or 5xx errors become `KeysUnavailableError` (code `keys_unavailable`). The web
    error mapper turns it into HTTP 503 `{ "error": "keys_unavailable" }` and the page
    message in Requirement 7.9.
- **Wrapper selection.** `selectKeyWrapper(env)` in `@inkwise/core/crypto` returns
  `KmsKeyWrapper` when `KMS_KEY_NAME` is set. When `INKWISE_ENV` is `staging` or
  `production` and the wrapper would be local, it throws
  `LocalKeyWrapper is for local development only` and the service exits (Requirement 7.7).
- **Quote hash.** `quote_hash` in the contract is `HMAC-SHA256(k_q, quote)` with
  `k_q = HKDF-SHA256(dek, info = "inkwise quote hash v1")`. A plain SHA-256 of a short quote
  ("then") could be reversed by guessing, so the hash is keyed per user. It is still 64 hex
  characters, as the contract requires.

### 3. Auth (Requirements 1, 2)

Files: `apps/web/src/server/auth/{config.ts,adapter.ts,google.ts,email.ts,messages.ts,guard.ts,rate-limit.ts}`,
`apps/web/src/app/api/auth/[...nextauth]/route.ts`, `apps/web/src/proxy.ts`.

```ts
// apps/web/src/server/auth/config.ts (shape)
export const { handlers, auth, signIn, signOut } = NextAuth({
  trustHost: true, // Cloud Run terminates TLS and forwards X-Forwarded-Host/Proto
  adapter: inkwiseAdapter(), // repo/auth.ts, all queries under withSystem('auth')
  session: {
    strategy: "database",
    maxAge: 30 * 24 * 3600,
    updateAge: 24 * 3600,
  },
  pages: {
    signIn: "/sign-in",
    verifyRequest: "/sign-in/check-email",
    error: "/sign-in",
  },
  providers: [
    Google({ allowDangerousEmailAccountLinking: true }), // reads AUTH_GOOGLE_ID / AUTH_GOOGLE_SECRET
    Resend({
      from: process.env.AUTH_EMAIL_FROM,
      maxAge: 15 * 60,
      sendVerificationRequest: sendMagicLink,
    }), // reads AUTH_RESEND_KEY
  ],
  callbacks: {
    signIn: googleVerifiedEmailOnly,
    redirect: safeRedirect,
    session: addUserId,
  },
});
```

Auth.js v5 facts this relies on (checked on authjs.dev):

- `AUTH_SECRET` is the only required variable. Provider variables named
  `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` and `AUTH_RESEND_KEY` are picked up automatically
  ([Migrating to v5: environment variables](https://authjs.dev/getting-started/migrating-to-v5),
  [Resend provider](https://authjs.dev/getting-started/providers/resend)).
- `trustHost: true` (or `AUTH_TRUST_HOST=true`) is needed behind a proxy and in Docker so
  Auth.js trusts `X-Forwarded-Host` ([Deployment](https://authjs.dev/getting-started/deployment)).
- `AUTH_URL` is optional in v5 because the host is inferred. We set it on staging anyway
  so that one canonical `run.app` host is used for the Google redirect URI (see the deploy
  section).
- With an adapter the session strategy defaults to `database`, and the cookie holds only
  the session token. Auth.js names it `__Secure-authjs.session-token` over HTTPS, with
  `HttpOnly` and `SameSite=Lax`. Plain HTTP on localhost drops `Secure` (Requirement 2.5).
  A test reads the `Set-Cookie` header.

#### Same-email linking with Google (Requirement 1.5)

`allowDangerousEmailAccountLinking` is a static provider flag
([provider reference](https://authjs.dev/reference/core/providers)). Without it, a
magic-link user who later tries Google gets `OAuthAccountNotLinked`
([errors](https://authjs.dev/reference/core/errors)). The flag is safe only for verified
emails. Google returns `email_verified` in the profile, and Auth.js documents checking it
in the `signIn` callback
([Google provider: email verified](https://authjs.dev/getting-started/providers/google)).
The `signIn` callback runs before Auth.js creates or links any user, so the check stops an
unverified address from ever reaching the linking step:

```ts
// apps/web/src/server/auth/google.ts
export function googleVerifiedEmailOnly({
  account,
  profile,
}: SignInParams): true | string {
  if (account?.provider !== "google") return true; // email links prove ownership themselves
  if (profile?.email_verified === true && typeof profile.email === "string")
    return true;
  return "/sign-in?error=GoogleEmailUnverified"; // a string return redirects
}
```

- Magic link first, Google second: the adapter's `getUserByAccount` misses,
  `getUserByEmail` finds the user, the flag lets Auth.js call `linkAccount`, and the person
  lands in the same User.
- Google first, magic link second: the email provider signs in by email to the existing
  User. No linking is needed.
- `email_verified` false or missing: the person sees "Google hasn't verified this email.
  Use the email link instead." on `/sign-in` and nothing is created or linked.

Tests: `google.test.ts` checks the callback for verified, unverified, missing and
non-Google cases. `config.test.ts` asserts the Google provider object has
`allowDangerousEmailAccountLinking === true` and the callback is wired. `repo/auth.test.ts`
proves that `linkAccount` after a magic-link user exists leaves one `user` row with two
sign-in methods.

#### Custom adapter (`apps/web/src/server/auth/adapter.ts` → `packages/db/src/repo/auth.ts`)

Implements `createUser`, `getUser`, `getUserByEmail`, `getUserByAccount`, `updateUser`,
`linkAccount`, `createSession`, `getSessionAndUser`, `updateSession`, `deleteSession`,
`createVerificationToken`, `useVerificationToken`. Each method runs in
`withSystem('auth')`.

- `createUser({ email, emailVerified, name, image })` runs the Signup_Gate (below) and in
  the same transaction inserts `user` (`id = user_id = uuidv7()`), `user_key` (a new DEK
  wrapped by the environment's KeyWrapper) and `workspace` (`Personal`)
  (Requirement 3.11). Wrapping happens before the transaction opens, so a KMS failure
  creates nothing.
- `linkAccount` stores only `type`, `provider` and `provider_account_id`. Inkwise does not
  call Google APIs, so OAuth access, refresh and id tokens are not stored. That is less
  data to leak.
- Sessions are stored as `session_token_hash = sha256(token)`. A database dump therefore
  cannot be replayed as cookies. `getSessionAndUser(token)` hashes before the lookup and
  returns null for an expired row.
- `createVerificationToken({ identifier, token, expires })` receives the token already
  hashed by Auth.js. It first counts unexpired tokens for `lower(identifier)`. Tokens live
  15 minutes (`maxAge: 15 * 60`), so the unexpired ones are exactly those created in the
  last 15 minutes and not yet used. At 5 or more it throws `MagicLinkRateLimited` and
  writes nothing (Requirement 1.14). This is the backstop for direct POSTs to
  `/api/auth/signin/resend`. The `/sign-in` server action runs the same count first, so the
  person sees the specific message.
- `useVerificationToken` deletes and returns the row, which makes links single-use.

#### Sign-in screens, `next` and messages

- `/sign-in` is a server component with two forms. "Continue with Google" is a server
  action calling `signIn("google", { redirectTo })`. The email form is a server action that
  validates the address with Zod (`z.email()`), checks the rate limit, then calls
  `signIn("resend", { email, redirectTo })`. The client component uses `useFormStatus` to
  show the pressed button's loading state with its label kept, and disables both buttons
  (Requirement 1.13).
- `redirectTo = safeNext(searchParams.next)`. `safeNext` (`packages/core/src/auth/next-path.ts`,
  pure) returns the value only if it starts with a single `/`, is not `//` or `/\`, has no
  scheme, parses with `new URL(value, "https://x.invalid")` to origin `https://x.invalid`,
  and isn't an auth route. Otherwise it returns `/write` (Requirements 1.6–1.8). The Auth.js
  `redirect` callback applies the same check to the callback URL, so a crafted
  `callbackUrl` can't escape either.
- `signInMessage(error, reason)` (`messages.ts`, pure) maps Auth.js error params to copy:

| Query                                                     | Message                                                        |
| --------------------------------------------------------- | -------------------------------------------------------------- |
| `error=Verification` (expired or used link)               | That link has expired. Enter your email for a new one.         |
| `error=EmailSignin` (Resend rejected)                     | We couldn't send the email. Try again in a minute.             |
| `error=OAuthCallbackError`, `OAuthSignin`, `AccessDenied` | Google sign-in didn't finish. Try again or use your email.     |
| `error=GoogleEmailUnverified`                             | Google hasn't verified this email. Use the email link instead. |
| `error=RateLimited` (server action)                       | Too many links requested. Try again in 15 minutes.             |
| `reason=expired`                                          | You were signed out. Sign in to carry on where you were.       |
| invalid email (server action state)                       | Enter an email address like name@example.com.                  |
| any other `error`                                         | Sign-in didn't finish. Try again or use the other option.      |

- `sendMagicLink` (`email.ts`) posts to Resend's REST API with `fetch`. The Auth.js Resend
  provider does the same, so the `resend` SDK isn't needed. It sends an `Idempotency-Key`
  of `magic-link/<sha256(token)>` so a retry can't send two emails
  ([Resend idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys)). It
  retries once on 429 or 5xx, then throws so Auth.js redirects with `error=EmailSignin`.
  The body is plain text and HTML with the link, and nothing is logged except the HTTP
  status. When `AUTH_EMAIL_TRANSPORT=sink` (allowed only when `INKWISE_ENV` is `local` or
  `test`; startup refuses it otherwise) it writes `{ to, url }` to
  `apps/web/e2e/.mail/<sha256(email)>.json` for Playwright.

#### Guarding pages and APIs (Requirements 2.2–2.4, 3.5)

- `apps/web/src/proxy.ts` (Next.js 16 renames `middleware` to `proxy`; it always runs on
  Node.js, so database calls are allowed, per the
  [Next.js 16 upgrade guide](https://github.com/vercel/next.js/blob/canary/docs/01-app/02-guides/upgrading/version-16.mdx))
  matches every path except `/`, `/sign-in`, `/sign-in/check-email`, `/account-deleted`,
  `/api/*`, `/_next/*` and static files. It calls `resolveViewer(request)` →
  `anon | expired | waitlisted | admitted`. Anon redirects to `/sign-in?next=<path+query>`.
  Expired (a session cookie with no live session) redirects to
  `/sign-in?reason=expired&next=...`. Waitlisted rewrites to `/waitlist` unless the path is
  `/waitlist`. Admitted continues.
- Pages call `requireViewer()` again (defence in depth) to get the user id.
- API route handlers are wrapped in `withViewer(handler)`. No session gives 401
  `{ "error": "session_expired" }`; waitlisted gives 403 `{ "error": "waitlisted" }`
  (Requirements 2.3, 3.5).
- Sign out is a server action calling `signOut({ redirectTo: "/sign-in" })`, which deletes
  the session row through the adapter (Requirement 2.1).

### 4. Signup gate and waitlist (Requirement 3)

Pure decision functions in `packages/core/src/signup/gate.ts`:

```ts
export interface GateConfig {
  cap: number;
  allowlist: ReadonlySet<string>;
} // lower-cased emails
export function decideFirstSignIn(
  input: { email: string; countedAdmitted: number },
  cfg: GateConfig,
):
  | { waitlisted: false; source: "allowlist" | "open" }
  | { waitlisted: true; source: "open" };
export function decideAdmission(
  input: { email: string; position: number; countedAdmitted: number },
  cfg: GateConfig,
): boolean;
// countedAdmitted = admitted users with seeded = false and signup_source <> 'allowlist'
```

- `SIGNUP_CAP` is parsed by `readGateConfig(env)`: a non-negative integer, default 200 when
  unset, and startup fails on a non-integer. `SIGNUP_ALLOWLIST` is a comma-separated list
  of emails (a secret on staging, because emails are personal data).
- **Counting rule.** The count excludes seeded users and users with
  `signup_source = 'allowlist'`, so allowlisted judges never use up a place. This is the
  invariant in Requirement 3.10. Requirement 3.2's "Admitted_Users that are not seeded" is
  read with the same exclusion.
- **Concurrency (3.9).** `repo/auth.ts#createUser` takes
  `select pg_advisory_xact_lock(hashtext('inkwise.signup_gate'))` inside the transaction
  before counting. Transaction-level advisory locks work under PgBouncer transaction mode;
  only session-level ones don't ([Neon pooling](https://neon.com/docs/connect/connection-pooling)).
  Concurrent first sign-ins therefore run the count-and-insert one at a time.
- **Admission later (3.7, 3.8).** When `resolveViewer` finds a waitlisted user, it calls
  `admitIfRoom(userId)`, which takes the same lock and computes the user's `position`: the
  rank among waitlisted users ordered by `(created_at, id)`, starting at 1. The user is
  admitted (`waitlisted = false`, `admitted_at = now()`) when the email is now on the
  allowlist (`signup_source` becomes `allowlist`) or when
  `countedAdmitted + position <= cap`. Under that rule nobody can be admitted ahead of an
  earlier joiner who is still waiting, and the cap holds.
- `/waitlist` shows the email, "You're number N on the waitlist." and "Sign out". The
  position is the same rank.

### 5. Account deletion (Requirement 4)

- `/settings/account` shows the email, the linked sign-in methods (from `account.provider`
  plus "Email link" when `email_verified` is set), "Sign out" and "Delete my account".
- `/settings/account/delete` has a text field and the primary "Delete everything" button,
  which is disabled until the trimmed, case-insensitive field equals the account email
  (Requirement 4.3). The button posts to `POST /api/account/delete` and shows a loading
  state that ignores further presses (Requirement 4.11).
- `account.deleteEverything()` runs in one `forUser` transaction and returns the per-table
  counts:
  1. `delete from user_key where user_id = $me` (crypto-shred first, Requirement 4.4)
  2. `update usage_event set user_id = null where user_id = $me` (Requirement 4.5)
  3. delete from every other table with `user_id`, leaves first. The list is generated
     from the Drizzle schema (`userDataTables()` in `schema/registry.ts`) in foreign-key
     order: suggestion, revision, document, book, skill_state, writer_profile,
     ai_spend_reservation, ai_spend_day, session, account, workspace
  4. `delete from "user" where id = $me`
- Any error rolls the whole transaction back, the API answers 500
  `{ "error": "delete_failed" }`, and the page shows the copy in Requirement 4.8.
- After a commit the handler deletes the session cookie and the client navigates to
  `/account-deleted`.
- The request body carries `{ userId, confirmEmail }`. If `userId` isn't the session's user,
  the API returns 403 `{ "error": "forbidden" }` before touching the database
  (Requirement 4.9).
- A later sign-in with the same email finds no user, so `createUser` runs again with a new
  id and a new DEK (Requirement 4.10).

### 6. Rubric, genre packs and the rule-id lock (Requirements 9, 10)

#### Schema changes (`packages/core/src/rubric/schema.ts`, additive)

- `Rule` keeps its fields. A `superRefine` adds the placeholder check: every `{name}` in
  `lesson` must be `{quote}`, or the error is `rule "<id>": unknown placeholder {name}`
  (Requirement 9.8).
- `GenrePack.limits` gains `max_chars_by_platform: { x?, linkedin?, instagram? }`. Tests
  pin `social_post` at 280, 3,000 and 2,200, and `script` sets `words_per_minute`
  (Requirement 10.4).
- `loadRubric` adds the checks: a genre pack that references a retired rule fails with
  `<genre>: rule "<id>" is retired` (10.3). The Zod issues it reports carry the path
  `rules.<index>.<field>`, and `RubricError` prefixes the file path (9.4).
- `Rubric.hash` becomes `sha256(rules.yaml bytes ‖ for each genre file in name order:
name ‖ bytes)`. Each pack also gets `packHash`. `promptVersion()` already mixes in the
  rubric hash, so any rubric or pack change changes the prompt version string
  (Requirement 10.7). The grammar prompt version string changes once because of this, and
  the eval cache misses on the first run after the change.

#### Content

`rubric/rules.yaml` grows from 6 to at least 30 active rules: at least 2 per category
(Requirement 9.2) and at least 12 with `esl: true` (Requirement 9.3), covering articles,
prepositions, tense agreement, subject-verb agreement, countable and uncountable nouns, and
question word order. All are written in Inkwise's own words. The product owner reviews
every new or changed rule at the CHECKPOINT (Requirement 9.9). Seven packs go in
`rubric/genres/<genre>.yaml`; they are starter packs, and spec 03a tunes them.

#### `rubric/rules.lock.json` (Requirement 9.7)

The lock records every rule id that has ever been committed. A shallow clone
(`actions/checkout` with `fetch-depth: 1`) has no history, so the check reads this file
instead.

```json
{
  "format": 1,
  "rules": {
    "one-real-idea": { "status": "active" },
    "name-the-thing": { "status": "active" },
    "than-then": { "status": "active" },
    "old-rule-example": { "status": "retired" }
  }
}
```

- Keys are sorted. Status is `active` or `retired`.
- `pnpm rubric:lock` (`packages/core/src/rubric/lock-cli.ts`) calls the pure
  `updateLock(lock, rules)`. It adds new ids as `active`, marks ids retired when the rule
  has `retired: true`, and never removes or un-retires an id.
- `checkLock(lock, rules)` (pure) returns the errors:
  - an id in the lock is missing from `rules.yaml`: `rule "<id>" was committed before and can't be removed; retire it with retired: true`
  - a rule in `rules.yaml` is missing from the lock: `rule "<id>" is new; run pnpm rubric:lock`
  - the lock says `retired` but the rule is active: `rule "<id>" was retired and can't come back; add a new id`
- `rubric.test.ts` runs `checkLock` on the real files as part of `pnpm test:rubric`, which
  the existing save hook already runs.
- **Retiring a rule:** set `retired: true` in `rules.yaml`, remove it from every genre pack
  (the loader fails otherwise), run `pnpm rubric:lock`, and commit both files. The id stays
  in both files for good.
- **Limit.** Someone who deletes an id from both files at once gets past the test. That
  shows up in review as a deleted line in `rules.lock.json`, and the strict-review agent's
  checklist gets the item "rules.lock.json lines are only ever added or changed to
  retired".

#### Registry_Sync (Requirements 10.5, 10.6)

`packages/db/src/registry-sync.ts` (`pnpm registry:sync`, also run by the migrate job after
migrations) loads the rubric and, as the owner role, runs
`insert ... on conflict (rule_id, content_hash) do nothing` for each rule and
`on conflict (genre, content_hash) do nothing` for each pack. `content_hash` is the sha256
of the canonical JSON of the parsed value. A second run on unchanged files inserts nothing,
so the tables are identical (idempotence).

### 7. Suggestion contract (Requirement 11)

`packages/core/src/contracts/suggestion.ts` keeps `ModelSuggestion`, `Suggestion` and
`acceptModelSuggestions`. Changes:

- `acceptModelSuggestions(target, activeRuleIds, candidates)` is called with active
  (not retired) ids only (Requirement 11.6). It already drops quotes that occur fewer than
  `occurrence` times (11.5) and is property-tested (11.7).
- All schemas are `.strict()`, so an unknown field is rejected (11.8).
- New `contracts/review.ts`:

```ts
export const ReviewStatus = z.enum([
  "ok",
  "will_retry",
  "blocked",
  "over_budget",
]);
export const ReviewResponse = z
  .object({
    status: ReviewStatus,
    suggestions: z.array(Suggestion).max(50),
    retry_after_ms: z.number().int().positive().optional(),
  })
  .strict();
export const REVIEW_STATUS_COPY = {
  will_retry: "Suggestions will retry",
  blocked: "Inkwise can't review this passage",
  over_budget: "Suggestions are paused until tomorrow",
} as const;
```

- `docs/contracts/suggestion.md` has one table per schema (`Suggestion`, `ReviewResponse`)
  with the columns Field, Type, Limits, Meaning, and one JSON example per schema.
  `contracts/doc-sync.test.ts` parses every ``| `field` |`` row under each `## Schema`
  heading, compares the set with the Zod shape keys, and validates the JSON examples
  against the schemas (Requirement 11.3).

### 8. Shared document schema (Requirement 12)

Files: `packages/core/src/doc/{schema.ts,validate.ts,yjs.ts,words.ts,index.ts}`. Export
`@inkwise/core/doc`.

- `schema.ts` builds a `prosemirror-model` `Schema` with these nodes: `doc`, `paragraph`,
  `heading` (attr `level` 1–3), `blockquote`, `bulletList`, `orderedList` (attr `start`),
  `listItem`, `hardBreak`, `text`. Its marks are `bold`, `italic`, `link` (attr `href`) and
  `inkwiseOrigin` (attr `origin: "show_me" | "write_for_me"`). Names follow TipTap's
  defaults (camelCase), so spec 02's TipTap extensions map one to one.
- `validate.ts#validateDocJson(json)` returns `{ ok: true, doc }` or
  `{ ok: false, error: "unknown node \"<name>\"" | "unknown mark \"<name>\"" | "link href scheme not allowed" | ... }`.
  It walks the JSON, checks names against the schema, checks link `href` with
  `new URL(href).protocol ∈ {http:, https:, mailto:}`, and then calls
  `Node.fromJSON(schema, json).check()` (Requirements 12.5, 12.6).
- `yjs.ts#docToYDoc(json, field = "default")` and `yDocToDoc(ydoc, field)` write and read a
  `Y.XmlFragment` the same way y-prosemirror does: element per node with attrs as
  attributes, `Y.XmlText` per text run, marks as text formatting attributes. `default` is
  the fragment name TipTap's Collaboration extension uses.
- `words.ts#wordCount(json)` counts Unicode word segments with `Intl.Segmenter`
  (`granularity: "word"`, `isWordLike`). Block boundaries count as separators.
- Imports: only `prosemirror-model` and `yjs`. A test reads the `doc/` sources and fails on
  any import other than those two and relative paths (Requirement 12.2).
- The seed builds every revision state with `docToYDoc` then `Y.encodeStateAsUpdate`
  (Requirement 12.7).

### 9. AI gateway completion (Requirements 13, 14, 15)

#### Interfaces (changes to `packages/ai/src`)

```ts
// provider.ts
export type PromptPartKind =
  | "system"
  | "rubric"
  | "genre"
  | "profile"
  | "examples"
  | "context"
  | "target";
export interface PromptPart {
  kind: PromptPartKind;
  text: string;
}
export interface ProviderRequest {
  /* as today */ parts: string[];
  signal?: AbortSignal;
}
export type StreamChunk = {
  text: string;
  usage?: TokenUsage;
  blocked?: boolean;
};
export interface ModelProvider {
  generate(req: ProviderRequest): Promise<ProviderResult>;
  generateStream(req: ProviderRequest): AsyncIterable<StreamChunk>;
}

// gateway.ts
export type UsageStatus =
  | "ok"
  | "invalid_output"
  | "blocked"
  | "provider_error"
  | "timeout"
  | "budget_exceeded"
  | "cancelled";
export interface RunRequest<T> {
  route: Route;
  userId: string | null;
  model: string;
  promptVersion: string;
  parts: PromptPart[]; // replaces system + parts; order enforced
  schema: z.ZodType<T>;
  jsonSchema: unknown;
  thinking: ThinkingLevel;
  maxOutputTokens: number;
  timeoutMs: number;
  estimatedInputTokens?: number;
  signal?: AbortSignal;
  userChoice?: boolean; // true when the writer picked the model (13.12)
}
export interface StreamRequest<T> extends Omit<RunRequest<unknown>, "schema"> {
  itemsKey: string; // e.g. "suggestions"
  itemSchema: z.ZodType<T>;
}
export interface StreamHandle<T> {
  items: AsyncIterable<T>;
  done: Promise<StreamResult>;
}
export type StreamResult = {
  status: UsageStatus;
  usage: UsageEvent;
  dropped: number;
};

class Gateway {
  run<T>(req: RunRequest<T>): Promise<RunResult<T>>;
  stream<T>(req: StreamRequest<T>): StreamHandle<T>;
}
```

- **Order of parts (13.4).** `assertPartOrder(parts)` requires the kinds to appear in the
  order system, rubric, genre, profile, examples, context, target (each optional, none
  repeated out of order). Otherwise it throws `PromptOrderError` before any budget or
  provider call. The `system` part becomes `systemInstruction`; the rest become `contents`
  parts in order. `grammarRoute` moves to `[{system}, {rubric: rules}, {genre}, {target}]`.
  The template rendering is unchanged, so the prompt file and its lock hash don't change.
- **Typed errors.** `UnknownModelError` (exists, 13.11), `UnsupportedThinkingLevelError`
  (replaces the generic `Error`, 13.5), `ModelNotOfferedError` when
  `userChoice && !model.offeredFor[route]` (13.12), `BudgetExceededError` (exists, 13.10),
  and `ProviderUnavailableError` with `retryable = true` (13.7).
- **Retries and timeout (13.6, 13.7).** The loop exists. Spec 01 passes a combined
  `AbortSignal.any([caller, AbortSignal.timeout(remaining)])` to every attempt, so the
  gateway returns within the timeout plus scheduling slack. A fake-clock test asserts
  under 500 ms over. Backoff is jittered, and a retry happens only if
  `left > backoff + 100 ms`.
- **Blocked (13.8)** stays a status. **Invalid output (13.9)** keeps one retry, then
  `invalid_output`.
- **`provider_ms`.** The gateway times each provider attempt and sums them into
  `UsageEvent.providerMs`. Gateway overhead is `latency_ms - provider_ms`, which is how
  Requirement 18.4 is measured.

#### Streaming (13.2, 13.3)

`GeminiProvider.generateStream` calls `client.models.generateContentStream` with the same
config as `generate` and the abort signal in `config.abortSignal`. It yields
`{ text: chunk.text, usage }` per chunk, taking `usageMetadata` from the latest chunk that
has it. It yields `blocked` when `promptFeedback.blockReason` or a `SAFETY` /
`PROHIBITED_CONTENT` finish reason appears
([js-genai `generateContentStream`](https://googleapis.github.io/js-genai/release_docs/classes/models.Models.html)).

`packages/ai/src/stream-json.ts#createItemScanner(itemsKey)` is a pure incremental scanner.
`push(text)` returns the raw JSON strings of the array elements under top-level
`itemsKey` that became complete in this chunk. It tracks strings, escapes and depth, and
needs no dependency. `finish()` returns the whole buffer for a final `JSON.parse`.

`Gateway.stream`:

1. Validates the model, thinking level, offer and part order, then reserves budget, the
   same as `run`.
2. Feeds each provider chunk to the scanner. Each complete element is parsed and checked
   with `itemSchema`; valid ones are yielded at once and invalid ones are counted in
   `dropped`.
3. A retryable provider error before the first yielded item retries the way `run` does.
   After an item has been yielded, it ends with `provider_error` and keeps the items
   already delivered. Retrying then would duplicate or contradict them.
4. If the final buffer doesn't parse as `{ [itemsKey]: [...] }` and nothing was yielded,
   the call retries once and then ends `invalid_output`. If items were yielded, the status
   is `ok` with `dropped` reported.
5. **Cancellation.** When the caller aborts `signal`, the provider request is aborted, the
   iterator returns, and one usage event with status `cancelled` is written with the last
   reported token counts. If the provider reported no usage yet, it uses the input estimate
   with zero output. The reservation settles at the cost of those tokens.
6. `done` resolves after the usage event is written. It never rejects for provider
   failures; callers read `status`.

#### Budget store in Postgres (Requirement 15)

Tables: `ai_spend_day` and `ai_spend_reservation` (see Data Models).
`packages/db/src/repo/budget.ts#PgBudgetStore` implements `BudgetStore.reserve`. Each call
is one `withSystem('budget')` transaction:

1. Release stale reservations for the same env and day:
   `update ai_spend_reservation set released_at = now(), actual_micros = 0 where env = $1 and day = $2 and released_at is null and expires_at < now() returning ...`,
   then subtract their `micros` from the counters (Requirement 15.5; `expires_at` is
   reserve time plus 10 minutes).
2. Upsert the counter rows for the scopes that have a cap
   (`total`, `route:<route>`, `user:<id>`) with `on conflict do nothing`.
3. `select ... from ai_spend_day where (env, day, scope_key) in (...) order by scope_key for update`.
   Rows are locked in a fixed order, so concurrent reservers cannot deadlock.
4. For each row, if `settled + reserved + micros > cap_micros` for that scope, roll back and
   throw `BudgetExceededError(scope)`.
5. Otherwise `reserved += micros` on each row, and insert the reservation row.

`release(actual)` is one transaction: lock the reservation row, and if `released_at` is
null, set `released_at` and `actual_micros`, then apply `reserved -= micros` and
`settled += actual` to the same counter rows. A second release does nothing.

`day` is `utcDay(now)` (exists), so a new UTC day starts new rows at zero
(Requirement 15.6). Caps come from `budget.config.ts` and are passed per call; they are
not stored, so a config change takes effect at once.

The gateway's worst-case reservation (`maxCostMicros × 2`) is unchanged.

#### Usage sink (Requirement 14)

`packages/db/src/repo/usage.ts#PgUsageSink.record(event)` inserts one row in
`withSystem('usage')`. The gateway's `emit` wraps it with `recordWithRetry`: three attempts
with 50, 200 and 800 ms waits, then `Sentry.captureMessage("usage_event write failed", { tags: { route, model, status } })`.
Only those tags are sent; there is no `extra`. A failed write never fails the AI call
(Requirement 14.6). `usageSummary(env, day)` returns
`{ route, model, calls, costMicros, cachedShare }` rows grouped by route and model
(Requirement 14.7). `cachedShare = sum(tokens_cached) / nullif(sum(tokens_in), 0)`.

`apps/web/src/server/ai.ts` builds the gateway per environment: `PgBudgetStore` and
`PgUsageSink` for `staging` and `production` (Requirements 14.4, 15.1), and
`MemoryBudgetStore` with a Postgres sink locally. Evals keep the in-memory store and the
file report (Requirement 16.7).

### 10. Logger and error reporting (Requirement 19)

- `packages/core/src/observability/logger.ts`:

```ts
export type LogMsg = "request" | "sign_in" | "sign_out" | "signup_gate" | "account_deleted"
  | "ai_call" | "budget_refused" | "decrypt_failed" | "keys_unavailable" | "seed" | "migrate" | "job_failed" | "perf";
export const LOG_FIELDS = ["request_id","user_id","document_id","route","model","status","code",
  "count","duration_ms","attempts","env","job","table","http_status","prompt_version","position"] as const;
export function createLogger(sink = (line: string) => process.stdout.write(line + "\n")): {
  info(msg: LogMsg, fields?: Partial<Record<(typeof LOG_FIELDS)[number], string | number | boolean>>): void;
  error(msg: LogMsg, fields?: ...): void;
};
```

Keys outside `LOG_FIELDS` are dropped. String values are kept only when they match
`^[A-Za-z0-9_.:@+\-/]{0,80}$` (ids, enums, routes); anything else becomes `"[dropped]"`.
The message is a closed union, so no dynamic text can be logged (Requirement 19.1). An
ESLint `no-restricted-syntax` rule bans `console.*` with a non-literal first argument in
`apps/**/src` and `packages/**/src`, except in the logger and CLI files.

- `scrubEvent` (exists) also replaces every `exception.values[].value` with
  `<type>:<code>`, where `code` is the `code` property of an Inkwise error (for example
  `keys_unavailable`) or `unknown`. Every exception message is replaced, whether or not it
  holds Writer_Text, so detection isn't needed (Requirement 19.2). `apps/web` uses the same
  `scrubEvent` in `sentry.server.config.ts`, `sentry.edge.config.ts` and
  `instrumentation-client.ts`.
- No analytics SDK is added in this spec. A test asserts that `apps/web/package.json` has
  no dependency matching a known analytics list, and the client bundle scan adds the email
  regex `[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}` (allowed only for
  `hello@mail.inkwise.io`) (Requirement 19.4).

### 11. Screens (Requirement 8)

None of these screens is designed in `docs/design/screens/`. They are composed from
`tokens.css` and the patterns in `components.md` (buttons §16, library empty state §14),
and flagged at the checkpoint. Files: `apps/web/src/app/(auth)/sign-in/page.tsx`,
`(auth)/sign-in/check-email/page.tsx`, `(app)/waitlist/page.tsx`, `(app)/write/page.tsx`
with `loading.tsx` and `error.tsx`, `(app)/settings/account/page.tsx`,
`(app)/settings/account/delete/page.tsx`, `(public)/account-deleted/page.tsx`. Components
go in `apps/web/src/components/<name>/` (`sign-in-form`, `document-list`, `delete-account-form`).

- `/write`: a server component calls `forUser(viewer.id, r => r.documents.list({ cursor }))`.
  Rows show the decrypted title, the genre label and the relative last-changed time. "Next
  page" is a link to `/write?cursor=<nextCursor>`, so reload and back keep the page
  (Requirement 8.5). The cursor is
  `base64url("<updated_at ISO>|<id>")`, decoded and validated by `decodeCursor`; a bad
  cursor is treated as the first page.
- Loading: `loading.tsx` shows three 1-line shimmer rows in `--ink-sand` (the card loading
  pattern in components.md §5).
- Empty: "Your first draft starts here" (components.md §14).
- Error: `error.tsx` shows "We couldn't load your drafts. Your work is safe. Try again." and
  a "Try again" button that calls `reset()`. `keys_unavailable` shows the Requirement 7.9
  copy instead.
- Every screen: one primary (accent) button per region, 44 px hit targets, the focus
  outline from tokens, no hard-coded styles (lint rule `inkwise/no-hardcoded-style`).

### 12. Seed (Requirement 17)

- `seedHeavy` adds, for the heavy user: 120 suggestions across every status (20 per
  status), 3 `writer_profile` versions, and `skill_state` rows for 10 rules across
  `blog`, `script` and `novel_chapter`. All Writer_Text goes through the codec, and revision
  states are built with `docToYDoc`.
- Idempotence: the existing delete-then-insert of the heavy user, inside one transaction,
  now deletes the new tables' rows too. It touches no other user (Requirement 17.4).
- The production check no longer has an override. If `INKWISE_ENV=production`, or the
  database reports `current_setting('inkwise.env', true) = 'production'` (set once per
  Neon branch with `ALTER DATABASE neondb SET inkwise.env = '...'`), the seed prints
  `Seeding production is not allowed` and exits 1 before writing (Requirement 17.5).
  `SEED_CONFIRM_PRODUCTION` is removed.
- The seed uses `DATABASE_URL_MIGRATE` (owner). On Neon that role bypasses RLS, and in
  Docker and CI `postgres` is a superuser, so the seed needs no RLS context. On staging the
  seed runs as the Cloud Run Job `inkwise-seed-staging` so data keys are wrapped with the
  staging KMS key. A locally wrapped key would not unwrap on staging.

### 13. Deploy, secrets and CI (Requirement 20)

#### Secrets and environment variables

| Name                                    | local (`.env.local`, set by the product owner)   | CI (GitHub Actions)                                                                           | staging (Secret Manager → Cloud Run)                                        |
| --------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `DATABASE_URL`                          | app role on Docker Postgres or a Neon dev branch | `postgres://inkwise_app:ci-only@localhost:5432/inkwise` (CI-only password, service container) | `staging-database-url` (app role, pooled) → web, sync, jobs, perf job       |
| `DATABASE_URL_MIGRATE`                  | owner on the same database                       | `postgres://postgres:postgres@localhost:5432/inkwise`                                         | `staging-database-url-migrate` (owner, direct) → migrate and seed jobs only |
| `DATABASE_URL_TEST`                     | optional (owner)                                 | same as `DATABASE_URL_MIGRATE`                                                                | —                                                                           |
| `AUTH_SECRET`                           | `openssl rand -base64 33`                        | generated per run in the workflow                                                             | `staging-auth-secret` (exists) → web                                        |
| `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET` | a local OAuth client (optional)                  | dummy values; Google isn't called in CI                                                       | `staging-google-oauth-id` / `staging-google-oauth-secret` → web             |
| `AUTH_RESEND_KEY`                       | optional with the sink                           | unset (`AUTH_EMAIL_TRANSPORT=sink`)                                                           | `staging-resend-api-key` → web                                              |
| `AUTH_EMAIL_FROM`                       | `Inkwise <hello@mail.inkwise.io>`                | same                                                                                          | env var `Inkwise <hello@mail.inkwise.io>`                                   |
| `AUTH_EMAIL_TRANSPORT`                  | `sink` or `resend`                               | `sink`                                                                                        | unset (means `resend`); `sink` refused at startup                           |
| `AUTH_URL`                              | `http://localhost:3000`                          | `http://localhost:3000`                                                                       | env var set to the service's canonical URL by the deploy script             |
| `KMS_KEY_NAME`                          | unset (local wrapper)                            | unset                                                                                         | `staging-kms-key-name` → web, sync, jobs, seed job                          |
| `LOCAL_KEK_BASE64`                      | set                                              | generated per run                                                                             | never set                                                                   |
| `SIGNUP_CAP`                            | optional                                         | `3` in the waitlist e2e project                                                               | env var `200`                                                               |
| `SIGNUP_ALLOWLIST`                      | optional                                         | e2e allowlist email                                                                           | `staging-signup-allowlist` (optional) → web                                 |
| `GEMINI_API_KEY`                        | paid-tier key                                    | unset (no AI calls in the gate)                                                               | `staging-gemini-api-key` (exists)                                           |
| `SYNC_JWT_SECRET`, `SENTRY_DSN`         | as today                                         | as today                                                                                      | as today                                                                    |
| `INKWISE_ENV`                           | `local`                                          | `test`                                                                                        | `staging`                                                                   |

`.env.example` gets every name above with no values. The product owner edits `.env.local`;
the agent never reads or writes it, because the repo's hooks block that.

#### Changes to `scripts/gcp-bootstrap.sh` (idempotent; run again for staging)

- `external` adds `database-url-migrate` and `signup-allowlist`.
- Generates `kms-key-name` with the value
  `projects/$P/locations/$R/keyRings/inkwise/cryptoKeys/$ENV-dek-wrap` when it has no
  version.
- Grants: `database-url` to web, sync and jobs only (the migrate SA loses it).
  `database-url-migrate` to migrate only. `kms-key-name` to web, sync, jobs and migrate.
  `signup-allowlist` to web. On `staging` only, the migrate SA gets
  `roles/cloudkms.cryptoKeyEncrypterDecrypter` on `staging-dek-wrap` for the seed job;
  production does not.

#### Changes to `scripts/deploy-staging.sh`

The script keeps `source scripts/lib/guard-gcloud.sh` as its first line. That pins
`CLOUDSDK_CONFIG="$HOME/.config/gcloud-inkwise"` and stops unless account and project match
`.envrc` (Requirement 20.6). The `gc` wrapper stays.

1. **Pre-flight.** The script requires enabled versions of `database-url`,
   `database-url-migrate`, `auth-secret`, `google-oauth-id`, `google-oauth-secret`,
   `resend-api-key` and `kms-key-name`. If any is missing it stops and names it, instead of
   skipping like Session 0 did. `gemini-api-key`, `sentry-dsn` and `signup-allowlist` stay
   optional.
2. **Build** as today. `cloudbuild.yaml` adds the `rubric/` directory to the migrate
   image's build context (the Dockerfile copies `rubric/`), and the migrate image gets a
   second entry point `dist/seed.js` and a third `dist/perf.js`.
3. **Migrate job.** `--set-secrets "DATABASE_URL_MIGRATE=$ENV-database-url-migrate:latest"`.
   The command runs migrations, then Registry_Sync. A failure stops the deploy.
4. **Web service.** Secrets:
   `DATABASE_URL=$ENV-database-url:latest, AUTH_SECRET=$ENV-auth-secret:latest, AUTH_GOOGLE_ID=$ENV-google-oauth-id:latest, AUTH_GOOGLE_SECRET=$ENV-google-oauth-secret:latest, AUTH_RESEND_KEY=$ENV-resend-api-key:latest, KMS_KEY_NAME=$ENV-kms-key-name:latest, SYNC_JWT_SECRET=..., GEMINI_API_KEY=..., SENTRY_DSN=..., SIGNUP_ALLOWLIST=...`
   (the last three only when they have a version). Env vars:
   `INKWISE_ENV=staging, SENTRY_RELEASE=$TAG, AUTH_EMAIL_FROM=Inkwise <hello@mail.inkwise.io>, SIGNUP_CAP=200`.
   The value has spaces and `<>`, so the script uses gcloud's alternate delimiter syntax:
   `--set-env-vars "^@^INKWISE_ENV=staging@AUTH_EMAIL_FROM=Inkwise <hello@mail.inkwise.io>@..."`.
5. **`AUTH_URL` pinning.** After the web deploy the script reads `status.url`. If the
   service's `AUTH_URL` differs, it runs
   `gc run services update inkwise-web-$ENV --region "$R" --update-env-vars AUTH_URL=$WEB`.
   That happens on the first deploy only, because the URL is stable afterwards. It prints
   the Google redirect URI to register: `$WEB/api/auth/callback/google`.
6. **Sync and jobs** get `DATABASE_URL` (app role) and `KMS_KEY_NAME`.
7. **Optional flags.** `--seed` deploys and executes `inkwise-seed-staging` (migrate image,
   `dist/seed.js`, migrate SA, `DATABASE_URL_MIGRATE` and `KMS_KEY_NAME`). `--perf` executes
   `inkwise-perf-staging` (web SA, `DATABASE_URL` app role, `KMS_KEY_NAME`) and prints the
   p95 numbers.
8. **Health and smoke.** As today, plus `curl -fsS "$WEB/sign-in"` must return 200, and
   `GET $WEB/api/documents` without a cookie must return 401 with `session_expired`.

#### CI (`.github/workflows/ci.yml`)

- Adds `services.postgres: image: pgvector/pgvector:pg17` with
  `POSTGRES_PASSWORD=postgres`, `POSTGRES_DB=inkwise` and a health check.
- A step `bash scripts/ci/db-setup.sh` runs `pnpm db:migrate` as `postgres`, which creates
  `inkwise_app NOLOGIN`. It then runs
  `ALTER ROLE inkwise_app LOGIN PASSWORD 'ci-only'`; the password is a throwaway for an
  ephemeral container, never used outside CI. Finally it runs `pnpm registry:sync`.
- The workflow sets the CI column of the table above in `env`. `AUTH_SECRET` and
  `LOCAL_KEK_BASE64` are generated with `openssl rand` in a step and exported through
  `$GITHUB_ENV` with `::add-mask::`.
- `pnpm gate` is unchanged as a command. With `DATABASE_URL_TEST` set, the isolation and
  budget tests run on real Postgres. Locally without it they run on PGlite.
- `actions/checkout` keeps the default `fetch-depth: 1`. Nothing reads git history.

### 14. One-time step for the product owner

These are run once by the product owner, not by the agent. They are needed before the first
spec-01 staging deploy, and before `pnpm dev` works locally with the app role. Every
`gcloud` command uses `CLOUDSDK_CONFIG="$HOME/.config/gcloud-inkwise"`. The helper script
`scripts/setup-db-roles.sh` (built in this spec) does steps B–D in one go. It starts with
`source scripts/lib/guard-gcloud.sh` for the staging target, reads URLs with `read -rs`,
and never prints a password. The manual commands are listed so each step can be checked.

**A. Re-run the bootstrap for the new secrets and grants**

```bash
scripts/gcp-bootstrap.sh staging     # sources guard-gcloud.sh: CLOUDSDK_CONFIG pinned, account/project checked
```

**B. Create the app role on the Neon `staging` branch** (owner, direct connection; take
the owner's direct connection string from the Neon console, staging branch, "Pooled
connection" switched off)

```bash
read -rs NEON_OWNER_DIRECT_URL        # paste: postgresql://neondb_owner:...@ep-xxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require
INKWISE_APP_PW="$(openssl rand -hex 24)"   # 192 bits; Neon needs plain-text passwords with ≥ 60 bits of entropy
psql "$NEON_OWNER_DIRECT_URL" -v ON_ERROR_STOP=1 -v pw="$INKWISE_APP_PW" <<'SQL'
CREATE ROLE inkwise_app WITH LOGIN PASSWORD :'pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT NOREPLICATION;
ALTER DATABASE neondb SET inkwise.env = 'staging';
SQL
```

If the role already exists (for example a migration created it `NOLOGIN`), use
`ALTER ROLE inkwise_app WITH LOGIN PASSWORD :'pw';` instead. The grants and `FORCE` come
from migration `0002` on the next deploy. Check the role with
`psql "$NEON_OWNER_DIRECT_URL" -c "select rolname, rolbypassrls, rolsuper from pg_roles where rolname = 'inkwise_app'"`.
Expect `f`, `f`.

**C. Store both connection strings in Secret Manager** (new versions; old versions stay
until disabled)

```bash
# Pooled app-role URL: the staging pooler host (the "-pooler" endpoint) with the new role.
printf '%s' "postgresql://inkwise_app:${INKWISE_APP_PW}@ep-xxx-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require" \
  | CLOUDSDK_CONFIG="$HOME/.config/gcloud-inkwise" gcloud secrets versions add staging-database-url \
      --project "$INKWISE_GCP_PROJECT" --data-file=-
# Direct owner URL for migrations and the seed.
printf '%s' "$NEON_OWNER_DIRECT_URL" \
  | CLOUDSDK_CONFIG="$HOME/.config/gcloud-inkwise" gcloud secrets versions add staging-database-url-migrate \
      --project "$INKWISE_GCP_PROJECT" --data-file=-
unset INKWISE_APP_PW NEON_OWNER_DIRECT_URL
```

Before these commands, check that `CLOUDSDK_CONFIG="$HOME/.config/gcloud-inkwise" gcloud config get account`
and `... gcloud config get project` print `INKWISE_GCP_ACCOUNT` and `INKWISE_GCP_PROJECT`
from `.envrc`. The helper script checks this itself through the guard.

**D. Fill the auth secrets** (if they are still empty; bootstrap lists the empty ones)

```bash
printf '%s' '<google client id>'     | CLOUDSDK_CONFIG="$HOME/.config/gcloud-inkwise" gcloud secrets versions add staging-google-oauth-id     --project "$INKWISE_GCP_PROJECT" --data-file=-
printf '%s' '<google client secret>' | CLOUDSDK_CONFIG="$HOME/.config/gcloud-inkwise" gcloud secrets versions add staging-google-oauth-secret --project "$INKWISE_GCP_PROJECT" --data-file=-
printf '%s' '<resend api key>'       | CLOUDSDK_CONFIG="$HOME/.config/gcloud-inkwise" gcloud secrets versions add staging-resend-api-key      --project "$INKWISE_GCP_PROJECT" --data-file=-
```

**E. Deploy, then register the Google redirect URI.** Run `scripts/deploy-staging.sh`. It
prints `https://<web url>/api/auth/callback/google`; add that URI to the OAuth client in
the Google Cloud console (APIs & Services → Credentials). Then `scripts/deploy-staging.sh --seed`
seeds the heavy user.

**F. Local or Neon dev branch.** Run `scripts/setup-db-roles.sh local`. It asks for the
owner URL of the local database, runs migrations, sets the app role's password, and prints
the two lines to add to `.env.local` (`DATABASE_URL=...inkwise_app...`,
`DATABASE_URL_MIGRATE=...owner...`). The product owner pastes them; the agent never edits
`.env.local`.

**How the isolation test proves RLS under the app role.** The test connects with
`DATABASE_URL_TEST` (owner), runs migrations, and then for every query under test opens the
transaction with `SET LOCAL ROLE inkwise_app`. In PGlite the default user is a superuser,
and `SET ROLE` to a `NOBYPASSRLS` role is how a superuser session gets checked by
policies. It then asserts:

- `pg_class.relrowsecurity` and `relforcerowsecurity` are true for every table with a
  `user_id` column (enumerated from the Drizzle schema, so new tables are covered);
- `pg_roles` shows `inkwise_app` with `rolbypassrls = false` and `rolsuper = false`, owning
  no table;
- a raw `select * from <table>` without a `user_id` filter, run as `inkwise_app` with
  `app.user_id = A`, returns no row of B's (Requirement 6.5);
- the same select with no `app.user_id` returns zero rows, and an insert fails
  (Requirement 6.6);
- as a control, the same raw select as the owner without `SET ROLE` returns B's rows. That
  proves the test can see a bypass when one exists, and that only the app role is
  protected.

### 15. API contracts

| Method and path                       | Auth                             | Request                                  | Responses                                                                                                                                                                                        |
| ------------------------------------- | -------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/auth/*`, `POST /api/auth/*` | Auth.js                          | Auth.js                                  | Auth.js redirects                                                                                                                                                                                |
| `GET /api/documents?cursor=`          | session, admitted                | —                                        | 200 `{ items: [{ id, title, genre, platform, updatedAt }], nextCursor: string \| null }`; 401 `{ error: "session_expired" }`; 403 `{ error: "waitlisted" }`; 503 `{ error: "keys_unavailable" }` |
| `POST /api/account/delete`            | session (admitted or waitlisted) | `{ userId: uuid, confirmEmail: string }` | 200 `{ deleted: true }` + `Set-Cookie` that clears the session; 400 `{ error: "confirm_mismatch" }`; 401; 403 `{ error: "forbidden" }`; 500 `{ error: "delete_failed" }`                         |
| `GET /api/healthz`                    | none                             | —                                        | 200 `{ ok: true }` (exists)                                                                                                                                                                      |

Request and response bodies are Zod schemas in `@inkwise/core/contracts/api.ts`, shared by
the client and the server.

### 16. URL map

| URL                             | Who               | Purpose                                                       |
| ------------------------------- | ----------------- | ------------------------------------------------------------- |
| `/`                             | anyone            | existing home                                                 |
| `/sign-in?next=&error=&reason=` | anyone            | Google and magic link                                         |
| `/sign-in/check-email`          | anyone            | "Check your email" after a link is sent                       |
| `/waitlist`                     | waitlisted        | position, email, Sign out                                     |
| `/write?cursor=`                | admitted          | document list (spec 02 replaces it with the designed library) |
| `/settings/account`             | signed in         | email, methods, Sign out, Delete my account                   |
| `/settings/account/delete`      | signed in         | typed-email confirmation                                      |
| `/account-deleted`              | anyone            | confirmation                                                  |
| `/api/...`                      | see API contracts |                                                               |

### 17. Performance measurement (Requirement 18)

- `scripts/perf/staging-check.ts` (the `inkwise-perf-staging` Cloud Run Job, sized like
  web: 1 vCPU, 512 MiB, asia-southeast1):
  - 18.2 and 18.3: times `documents.list` (50 titles) and `revisions.latest` + decrypt for
    the seeded 10,000-word document, 20 runs each, and prints p50 and p95.
  - 18.1: as a system task it creates a 10-minute session row for the heavy user (seeded
    users only; it refuses otherwise). It calls `GET $WEB/write` 20 times with that cookie,
    reads the `Server-Timing: app;dur=...` header that `/write` emits, then deletes the
    session.
- 18.4: `select percentile_cont(0.95) within group (order by latency_ms - provider_ms) from usage_event where env = 'staging' and created_at > now() - interval '1 day'`.
  The `usageSummary` query also reports it.

## Data Models

All changes are additive. Migration `0001` is generated by `pnpm db:generate` from the
schema below. Migration `0002` is the custom role, grant and FORCE migration. `0000` is
unchanged (Requirement 5.10). New tables use `uuidv7()` ids from app code, `timestamptz`
and integer micro-dollars (Requirement 5.9).

```mermaid
erDiagram
  user ||--o{ account : has
  user ||--o{ session : has
  user ||--|| user_key : has
  user ||--o{ workspace : owns
  workspace ||--o{ book : contains
  workspace ||--o{ document : contains
  document ||--o{ revision : has
  revision ||--o{ suggestion : reviewed_in
  document ||--o{ suggestion : about
  user ||--o{ writer_profile : versions
  user ||--o{ skill_state : per_rule_genre
  user ||--o{ usage_event : "nullable user"
  user ||--o{ ai_spend_day : "user scope rows"
  user ||--o{ ai_spend_reservation : "nullable user"
  rule ||--o{ suggestion : "rule_id (no FK)"
```

### Changed tables

| Table                                                   | Change                                                                                                                            |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `user`                                                  | add `admitted_at timestamptz null`; add own-rows and system-auth policies; index `user_waitlist_idx (waitlisted, created_at, id)` |
| `workspace`, `user_key`, `book`, `document`, `revision` | add policies (no column changes)                                                                                                  |
| `usage_event`                                           | enum `usage_status` gains `cancelled` (`ALTER TYPE ... ADD VALUE`); add `provider_ms integer null`; policies                      |

### New tables (`packages/db/src/schema/auth.ts`, `review.ts`, `learning.ts`, `registry.ts`, `budget.ts`)

**account**: `id uuid pk`, `user_id uuid not null → user.id cascade`, `type text not null`,
`provider text not null`, `provider_account_id text not null`, `created_at`. Unique
`(provider, provider_account_id)`. No OAuth tokens are stored.

**session**: `id uuid pk`, `user_id uuid not null → user.id cascade`,
`session_token_hash text not null unique` (sha256 hex), `expires timestamptz not null`,
`created_at`.

**verification_token**: `identifier text not null`, `token text not null` (already hashed
by Auth.js), `expires timestamptz not null`, `created_at`. Primary key
`(identifier, token)`; index `(identifier, expires)`. No `user_id` (steering exception).

**suggestion**:

| Column                             | Type                             | Notes                                                             |
| ---------------------------------- | -------------------------------- | ----------------------------------------------------------------- |
| `id`                               | uuid pk                          |                                                                   |
| `user_id`, `workspace_id`          | uuid not null                    | cascade                                                           |
| `document_id`                      | uuid not null → document cascade |                                                                   |
| `revision_id`                      | uuid not null → revision cascade |                                                                   |
| `anchor_from`, `anchor_to`         | text not null                    | base64 Yjs relative positions (client ids and clocks, no text)    |
| `quote_enc`                        | bytea not null                   | Writer_Text                                                       |
| `occurrence`                       | integer not null                 | ≥ 1                                                               |
| `quote_hash`                       | text not null                    | keyed HMAC, 64 hex                                                |
| `rule_id`                          | text not null                    | rubric id (no FK: retired rules stay in the registry)             |
| `category`                         | `rule_category` enum             | six categories                                                    |
| `severity`                         | `suggestion_severity` enum       | low, medium, high                                                 |
| `what_is_wrong_enc`, `pointer_enc` | bytea not null                   | Writer_Text (quotes the writer)                                   |
| `rewrite_enc`, `evidence_enc`      | bytea null                       | Writer_Text                                                       |
| `help_level`                       | `help_level` enum                | `1`, `2`, `3`, `mastered`                                         |
| `model`, `prompt_version`          | text not null                    |                                                                   |
| `status`                           | `suggestion_status` enum         | open, accepted, edited, rejected, fixed_self, stale; default open |
| `reject_reason`                    | `reject_reason` enum null        | `my_style`, `wrong`, `not_now` (components.md §5 chips)           |
| `created_at`, `updated_at`         | timestamptz                      |                                                                   |
| `resolved_at`                      | timestamptz null                 |                                                                   |

Indexes `(user_id, revision_id)`, `(user_id, document_id, created_at)`.

**writer_profile**: `id`, `user_id`, `workspace_id`, `version integer not null`,
`traits_enc bytea not null` (JSON of traits with evidence quotes), `summary_enc bytea null`,
`created_at`. Unique `(user_id, workspace_id, version)`. `profiles.insert` runs
`insert ... select coalesce(max(version), 0) + 1` and retries once on a unique violation.
The app role has no `UPDATE` grant, so earlier versions can't change (Requirement 5.6).

**skill_state**: `id`, `user_id`, `workspace_id`, `rule_id text`, `genre genre`,
`level help_level not null default '1'`, `state jsonb not null` (the `HelpState` counters
from `packages/core/src/help/machine.ts`; numbers and day stamps only, no text),
`updated_at`. Unique `(user_id, workspace_id, rule_id, genre)` (Requirement 5.7).

**rule** (Global_Registry): `id uuid pk`, `rule_id text not null`, `rubric_version integer`,
`content_hash text not null`, `body jsonb not null`, `retired boolean not null`,
`synced_at`. Unique `(rule_id, content_hash)`.

**genre_pack** (Global_Registry): `id uuid pk`, `genre genre not null`, `version integer`,
`content_hash text`, `body jsonb`, `synced_at`. Unique `(genre, content_hash)`.

**ai_spend_day**: `id uuid pk`, `env env_name`, `day date`, `scope_key text` (`total`,
`route:<route>`, `user:<uuid>`), `route text null`, `user_id uuid null → user.id cascade`,
`reserved_micros bigint not null default 0`, `settled_micros bigint not null default 0`,
`updated_at`. Unique `(env, day, scope_key)`. Check
`reserved_micros >= 0 and settled_micros >= 0`.

**ai_spend_reservation**: `id uuid pk`, `env`, `day date`, `route text`,
`user_id uuid null → user.id cascade`, `scope_keys text[] not null`, `micros bigint not null`,
`actual_micros bigint null`, `expires_at timestamptz not null`, `released_at timestamptz null`,
`created_at`. Index `(env, day, released_at, expires_at)`.

`docs/data-model.md` is regenerated by `pnpm db:docs` (the existing hook does this on
schema saves). The generator is also fixed to print SQL defaults instead of
`[object Object]` (Requirement 5.12).

### Writer_Text column inventory (Requirement 7.1)

| Table          | Encrypted columns                                                    |
| -------------- | -------------------------------------------------------------------- |
| book           | title_enc                                                            |
| document       | title_enc, intent_enc                                                |
| revision       | name_enc, state_enc                                                  |
| suggestion     | quote_enc, what_is_wrong_enc, pointer_enc, rewrite_enc, evidence_enc |
| writer_profile | traits_enc, summary_enc                                              |

`schema/registry.ts#encryptedColumns()` derives this list from the `_enc` suffix. A test
asserts that no `text` or `jsonb` column in a User*Data_Table, other than an allow-list
(`email`, `name`, `image`, ids, enums, `anchor*\*`, `model`, `prompt_version`, `rule_id`,
`route`, `scope_key`, `state`), exists without review. Adding a plaintext column then means
updating that list on purpose.

### Cost per use

| Operation                             | Model work                                       | Cost and how it is measured                                                                                                                     |
| ------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in, waitlist, `/write`, deletion | none                                             | $0 AI. Database: 2–3 transactions per page; KMS: one decrypt per request ($0.03 per 10,000 operations on KMS software keys)                     |
| Grammar sample call (eval and local)  | Gemini 4 Neon, thinking LOW, ≤ 600 output tokens | The 24 Nov smoke run cost $0.0619 for 10 calls, so about $0.0062 per call. Measured by `cost_micros` on each usage event (from `usageMetadata`) |
| `grammar-sample` full eval            | 10 items × 3 runs                                | about $0.19 per full run, reported in `docs/evals/grammar-sample/<date>.md`; cached items cost $0                                               |
| Gateway overhead                      | none                                             | `latency_ms - provider_ms` per usage event (Requirement 18.4)                                                                                   |

Spec 01 adds no product AI route, so there is no per-user AI cost yet. Budget caps per
environment stay as in `budget.config.ts`.

### AI route in this spec: `grammar` (sample)

- **Prompt.** `prompts/grammar/v1.md`, unchanged. Its outline is the system part (role,
  data-not-instructions rule, JSON-only reply, field limits, "empty list is a good
  answer"), the rubric slice (active correctness rules sorted by id), the genre, and the
  target sentence in a nonce-tagged `<data>` block. Spec 01 changes only how the parts are
  passed (typed and ordered), not their text.
- **Cached.** Implicit prefix caching. The system part and rubric slice come first and are
  byte-identical across calls. `tokens_cached` on usage events measures it.
- **Output schema.** `GrammarOutput` (`suggestions[]` of `rule_id`, `quote`, `occurrence`,
  `severity`, `what_is_wrong`, `pointer`), then `acceptModelSuggestions` with active rule ids.
- **Model.** `gemini-4-neon`, thinking `LOW`.
- **Eval.** `grammar-sample` (10 items). Thresholds: recall ≥ 90% as the mean of 3 runs,
  injection pass 100% on every run, false-alarm rate ≤ 20% reported (Requirement 16.3).
  The rubric hash change gives a new prompt version string, so the first full run after
  this spec misses the cache. That is expected and noted in the result file.

## Correctness Properties

_A property is a characteristic or behavior that should hold true across all valid
executions of a system — essentially, a formal statement about what the system should do.
Properties serve as the bridge between human-readable specifications and machine-verifiable
correctness guarantees._

After the prework analysis, redundant properties were merged: the many "A can't read/update/
delete B" criteria (6.1, 6.4, 6.9) become one isolation property quantified over every
repository method; 1.6–1.8 become one `safeNext` property; 3.2–3.4, 3.8 fold into the
signup-gate model (Property 7) and its cap invariant (Property 8); 7.2–7.4 become one
round-trip property. Each property below is implemented by a single property-based test
(fast-check, ≥ 100 runs) tagged `Feature: 01-foundation, Property N`.

### Property 1: Safe redirect stays same-origin or falls back to /write

_For all_ strings `s`, `safeNext(s)` returns `s` when `s` is a single-slash same-origin path
that is not an auth route, and returns `/write` for every other input (absolute URLs,
protocol-relative `//host`, `/\host`, backslashes, schemes, auth routes). The result is
always a path beginning with a single `/` and never points to another origin.

**Validates: Requirements 1.6, 1.7, 1.8**

### Property 2: Magic-link rate limit never exceeds five per fifteen minutes

_For all_ sequences of request timestamps for one email, the decision function
`allowedToSend(previousUnexpired, now)` permits a send only when fewer than 5 unexpired
tokens exist, so across any 15-minute window at most 5 links are ever issued.

**Validates: Requirements 1.14**

### Property 3: Delete-confirmation predicate matches only the exact email

_For all_ account emails `e` and typed strings `t`, `canDelete(e, t)` is true if and only if
`t` trimmed and lower-cased equals `e` lower-cased.

**Validates: Requirements 4.3**

### Property 4: Deleting an account removes all of its rows and none of another's

_For all_ generated row sets across every User_Data_Table for two users A and B, running
`account.deleteEverything()` as A leaves zero rows carrying A's id in any table and leaves
every B row unchanged, with A's `usage_event` rows kept but their `user_id` set to null.

**Validates: Requirements 4.4, 4.5, 4.7**

### Property 5: A failed deletion changes nothing

_For all_ generated row sets and every step index at which the deletion transaction is made
to fail, after the rolled-back attempt every row of the account is byte-identical to before.

**Validates: Requirements 4.8**

### Property 6: Per-user isolation across every repository method

_For all_ User_Data_Tables (enumerated from the Drizzle schema) and all `UserRepo` methods,
when A's rows and B's rows both exist and the method runs under `app.user_id = A` as the
`inkwise_app` role, the method returns, updates or deletes none of B's rows; and a raw
`select *` with no `user_id` filter returns none of B's rows, while the same query with no
`app.user_id` set returns zero rows and writes are rejected. `usage_event` reads never
return rows whose `user_id` is null.

**Validates: Requirements 6.1, 6.4, 6.5, 6.6, 6.9**

### Property 7: The signup gate decides admission by the counting rule

_For all_ emails, admitted counts and allowlists, `decideFirstSignIn` admits when the email
is on the allowlist (source `allowlist`) or the counted admitted total is below the cap, and
waitlists otherwise; a new user always gets a Data_Key and a `Personal` workspace.

**Validates: Requirements 3.2, 3.3, 3.4, 3.11**

### Property 8: The cap invariant holds and admission follows join order

_For all_ sequences of first sign-ins, cap changes and allowlist additions applied to the
signup-gate model, the number of admitted, non-seeded users that are not on the allowlist
never exceeds the cap, and the set of admitted waitlisters is always a prefix of the
waitlist ordered by join time.

**Validates: Requirements 3.7, 3.8, 3.10**

### Property 9: Writer_Text survives a write-then-read round trip

_For all_ Writer_Text values, rows and columns, writing through the Scoped_Repository and
reading the same row back returns the original value; and a ciphertext placed in another
row, column or user fails with a `DecryptError` whose message contains no ciphertext or
plaintext.

**Validates: Requirements 7.2, 7.3, 7.4, 7.5**

### Property 10: A request unwraps the Data_Key at most once

_For all_ sequences of repository calls made within one request scope, the number of
Key_Wrapper `unwrap` calls is at most one.

**Validates: Requirements 7.10**

### Property 11: Paging returns every row once in a stable order

_For all_ sets of a user's documents, paging from the first cursor to exhaustion returns
every document exactly once in non-increasing `(updated_at, id)` order with no page larger
than 50; and `decodeCursor(encodeCursor(x))` equals `x` for every valid cursor value.

**Validates: Requirements 6.10, 8.5**

### Property 12: The rubric loader reports the precise location of an error

_For all_ valid rubrics with exactly one injected fault (a corrupted field, a duplicate id,
an emptied category, or an unknown `{placeholder}`), `loadRubric` fails with an error that
names the file and, for a field fault, the rule index and field name; for a duplicate it
says `duplicate rule id "<id>"`; for an empty category `no active rule in category
"<category>"`; for a bad placeholder the rule id and the unknown placeholder.

**Validates: Requirements 9.4, 9.5, 9.6, 9.8**

### Property 13: Rubric and genre packs round-trip through YAML

_For all_ valid rubric and genre-pack values, serialising to YAML then parsing with the
loader produces an equal value.

**Validates: Requirements 10.8**

### Property 14: The rule-id lock never loses an id

_For all_ locks and rule lists, `updateLock` keeps every id already in the lock (adding new
ids as active and flipping removed-and-`retired` rules to retired), and `checkLock` fails
exactly when a locked id is absent from the rules, a rule is absent from the lock, or a
locked-retired id is active again.

**Validates: Requirements 9.7**

### Property 15: Registry sync is idempotent

_For all_ rubrics, running Registry_Sync twice on unchanged files leaves the `rule` and
`genre_pack` tables identical to the result of one run.

**Validates: Requirements 10.6**

### Property 16: The Suggestion contract keeps only grounded, known-rule suggestions

_For all_ reviewed texts and candidate lists, every Suggestion kept by
`acceptModelSuggestions` has a `quote` that occurs in the text at least `occurrence` times
and a `rule_id` that is an active rule; candidates failing either check, or carrying an
unknown field, are dropped.

**Validates: Requirements 11.5, 11.6, 11.7, 11.8**

### Property 17: A Suggestion round-trips through JSON

_For all_ valid Suggestions, parsing `JSON.stringify(suggestion)` with the Suggestion schema
produces an equal Suggestion.

**Validates: Requirements 11.4**

### Property 18: The document schema round-trips through Yjs

_For all_ documents valid under the Doc_Schema, converting to a Yjs document and back to
ProseMirror JSON produces an equal document, and `wordCount` returns the same number for the
document and for its Yjs round trip; JSON with an unknown node or mark, or a link `href`
whose scheme is not `http`, `https` or `mailto`, is rejected with the offending name.

**Validates: Requirements 12.3, 12.4, 12.5, 12.6**

### Property 19: Streaming JSON parsing equals whole-buffer parsing

_For all_ arrays of items and all ways of splitting their JSON serialisation into chunks,
the incremental scanner yields exactly the item strings that a single `JSON.parse` of the
whole buffer would produce, in order.

**Validates: Requirements 13.2**

### Property 20: Cost is non-negative and monotonic in token counts

_For all_ token counts and Model_Registry prices, `costMicros` returns a non-negative
integer, and increasing any one token count never decreases the cost.

**Validates: Requirements 14.5**

### Property 21: The budget store never exceeds a cap under concurrency

_For all_ sequences of concurrent reservations and settlements against Postgres, for every
scope the settled plus reserved spend stays at or below that scope's cap; a reservation not
settled within ten minutes is released; and a new UTC day starts at zero.

**Validates: Requirements 15.2, 15.4, 15.5, 15.6**

### Property 22: writer_profile versions increase and never change

_For all_ sequences of profile inserts for a user, the versions are `1..n` in order and
every earlier row is unchanged after later inserts; `skill_state` keeps exactly one row per
`(user, rule, genre)` across any sequence of upserts.

**Validates: Requirements 5.6, 5.7**

### Property 23: The logger drops everything outside the allow-list

_For all_ field objects, `createLogger().info/error` emits only keys in `LOG_FIELDS` whose
string values match the safe pattern, replacing any other value with `[dropped]`, and the
message is always one of the closed `LogMsg` union.

**Validates: Requirements 19.1**

### Property 24: No canary Writer_Text reaches logs or Sentry

_For all_ flows in this spec, when a canary string fills every Writer_Text field, the canary
appears in no captured log line and no scrubbed Sentry event (every exception message is
replaced by its class and code).

**Validates: Requirements 19.2, 19.3**

## Error Handling

| What fails                                  | Where                            | What the user sees                                                                                                                 | How it recovers                                                                               |
| ------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Invalid email typed                         | `/sign-in` server action         | "Enter an email address like name@example.com." by the field; no email sent                                                        | Re-enter; nothing stored (1.10)                                                               |
| Resend 4xx/5xx or network                   | `sendMagicLink`                  | "We couldn't send the email. Try again in a minute." on `/sign-in` (`error=EmailSignin`)                                           | Retried once on 429/5xx inside the call; idempotency key prevents a double send; user retries |
| >5 links in 15 min                          | server action + adapter backstop | "Too many links requested. Try again in 15 minutes."                                                                               | Wait; unexpired tokens age out (1.14)                                                         |
| Expired or used magic link                  | Auth.js                          | "That link has expired. Enter your email for a new one." (`error=Verification`)                                                    | Request a new link (1.9)                                                                      |
| Google cancelled/denied/misconfigured       | Auth.js                          | "Google sign-in didn't finish. Try again or use your email."                                                                       | Retry or use email (1.12)                                                                     |
| Google email not verified                   | `signIn` callback                | "Google hasn't verified this email. Use the email link instead."                                                                   | Sign in with the email link (1.5)                                                             |
| Session missing on a page                   | `proxy.ts`                       | redirect `/sign-in?next=<path>`                                                                                                    | Sign in, land back on `next` (2.2)                                                            |
| Session expired on a page                   | `proxy.ts`                       | redirect `/sign-in?reason=expired&next=<path>` with "You were signed out. Sign in to carry on where you were."                     | Sign in (2.4)                                                                                 |
| Session missing on an API                   | `withViewer`                     | HTTP 401 `{ "error": "session_expired" }`                                                                                          | Client redirects to sign-in (2.3)                                                             |
| Waitlisted user, any page/API               | `proxy.ts` / `withViewer`        | `/waitlist` with position; APIs 403 `{ "error": "waitlisted" }`                                                                    | Admitted when cap rises or allowlisted (3.5)                                                  |
| Concurrent first sign-in for the last place | advisory lock in `createUser`    | one admitted, others see `/waitlist`                                                                                               | Deterministic under the lock (3.9)                                                            |
| Delete email mismatch                       | `/api/account/delete`            | button stays disabled; API 400 `{ "error": "confirm_mismatch" }`                                                                   | Type the exact email (4.3)                                                                    |
| Delete for another user's account           | `/api/account/delete`            | HTTP 403 `{ "error": "forbidden" }`, nothing deleted                                                                               | — (4.9)                                                                                       |
| Deletion transaction fails                  | `account.deleteEverything()`     | "We couldn't delete your account. Nothing was removed. Try again." (500 `delete_failed`)                                           | Whole transaction rolls back; retry (4.8)                                                     |
| Cloud KMS unavailable                       | `KmsKeyWrapper`                  | HTTP 503 `{ "error": "keys_unavailable" }`; page "We can't open your writing right now. Your work is safe. Try again in a minute." | Retry when KMS recovers (7.9)                                                                 |
| LocalKeyWrapper in staging/prod             | `selectKeyWrapper` at startup    | service refuses to start; log "LocalKeyWrapper is for local development only"                                                      | Fix config and redeploy (7.7)                                                                 |
| Runtime role is owner/BYPASSRLS             | `assertRuntimeRole` at startup   | service exits with the role message                                                                                                | Point `DATABASE_URL` at `inkwise_app` (6.3)                                                   |
| Document list query fails                   | `/write` `error.tsx`             | "We couldn't load your drafts. Your work is safe. Try again." + Try again                                                          | `reset()` re-runs the load (8.4)                                                              |
| Provider 429/5xx within timeout             | Gateway                          | caller shows "Suggestions will retry" (`will_retry`)                                                                               | Jittered retry while time remains (13.6, 13.7)                                                |
| Provider still down at timeout              | Gateway                          | `will_retry`; `ProviderUnavailableError` within timeout + 500 ms                                                                   | Caller retries later (13.7)                                                                   |
| Provider safety block                       | Gateway                          | "Inkwise can't review this passage" (`blocked`, not an error)                                                                      | — (13.8)                                                                                      |
| Output fails schema twice                   | Gateway                          | `invalid_output`; no suggestions                                                                                                   | Next review tries again (13.9)                                                                |
| Over a daily cap                            | Gateway                          | `over_budget` / "Suggestions are paused until tomorrow"                                                                            | New UTC day resets (13.10, 15.6)                                                              |
| Stream cancelled                            | Gateway                          | items already delivered stay; `cancelled` usage event                                                                              | — (13.3)                                                                                      |
| Usage-event write fails                     | `recordWithRetry`                | nothing user-facing; Sentry message with route/model/status tags                                                                   | 3 retries, then report; AI call still returns (14.6)                                          |
| Seed targets production                     | seed CLI                         | "Seeding production is not allowed"; exits 1                                                                                       | — (17.5)                                                                                      |
| `gcloud` account/project mismatch           | `guard-gcloud.sh`                | deploy stops before any gcloud call                                                                                                | Switch config; the guard pins `CLOUDSDK_CONFIG` (20.6)                                        |
| Deploy secret missing                       | `deploy-staging.sh` pre-flight   | stops and names the missing secret                                                                                                 | Add the secret version (20)                                                                   |

Every data-fetching view (`/write`, `/waitlist`, `/settings/account`) has explicit loading,
empty and error states with the copy above — never "something went wrong".

## Testing Strategy

The gate (`pnpm gate`: typecheck → lint → test → build → e2e) runs all of the below and is
the evidence for every task. Property tests use **fast-check 4** (already a dependency) and
run ≥ 100 iterations; unit and integration tests use **Vitest 5**; end-to-end tests use
**Playwright 1.65**. PBT applies here because the foundation is full of pure logic
(redirect safety, the signup gate, encryption round trips, the help/profile data, the
rubric loader, cost, streaming, isolation), so the Correctness Properties above are each a
single property test. The parts that are IaC, external services or fixed rendering (the
deploy script, Google/Resend/KMS behaviour, screen layout) are covered by integration,
smoke and Playwright tests instead.

### Property-based tests (one per Correctness Property)

Each is tagged `Feature: 01-foundation, Property N: <text>` and lives next to its code:

- Properties 1, 3: `packages/core/src/auth/*.property.test.ts`
- Property 2: `packages/core/src/auth/rate-limit.property.test.ts`
- Properties 7, 8: `packages/core/src/signup/gate.property.test.ts` (8 is model-based: a
  reference model of the waitlist checked against the gate decisions)
- Properties 4, 5, 6, 9, 10, 11, 21, 22: `packages/db/src/repo/*.property.test.ts`, run on
  real Postgres via PGlite as `inkwise_app` (Docker/Neon when `DATABASE_URL_TEST` is set)
- Properties 12, 13, 14: `packages/core/src/rubric/*.property.test.ts`
- Properties 16, 17: `packages/core/src/contracts/suggestion.property.test.ts` (extends the
  existing file)
- Property 18: `packages/core/src/doc/doc.property.test.ts` (compares against `y-prosemirror`,
  a dev-only dependency used only in this test)
- Property 19: `packages/ai/src/stream-json.property.test.ts`
- Property 20: `packages/ai/src/cost.property.test.ts`
- Property 23: `packages/core/src/observability/logger.property.test.ts`
- Property 24: `apps/web/src/server/**/canary.property.test.ts` plus a core-level canary
  over `scrubEvent` and the logger across every flow's fakes

**Never** weaken an assertion to pass, hide a failure in a catch-all, write a test that only
imports, or mock the unit under test (tech.md). The isolation and budget property tests run
against real Postgres precisely so RLS and row locking are exercised, not mocked.

### Unit tests (specific examples and edge cases)

- Auth: `safeNext` edge strings; `signInMessage` map; the Google callback's four cases; the
  email validator rejecting whitespace/invalid shapes (Edge cases for 1.10); cookie flags
  from a `Set-Cookie` header (2.5); `SIGNUP_CAP` parsing including junk (3.1).
- Config guards: `assertRuntimeRole` for owner/BYPASSRLS/table-owner (6.3); `selectKeyWrapper`
  refusing local in staging (7.7); the seed production refusal (17.5).
- KMS: `KmsKeyWrapper` version parsing from the response `name` against a fake KMS client
  (7.8); `KeysUnavailableError` mapping to 503 (7.9).
- Deletion statement order and `usage_event` nulling with a spy (4.4, 4.5).
- `ReviewResponse` status copy and `docs/contracts/suggestion.md` doc-sync (11.2, 11.3).

### Schema / smoke tests

- Catalog tests over the Drizzle schema: every User_Data_Table has `user_id`, RLS enabled
  and forced (6.2); UUIDv7 ids, `timestamptz`, integer money on new tables (5.9); Auth.js
  tables present (5.1); genre and origin enum values kept (5.2, 5.3); registry tables (5.5);
  `ai_spend_day` columns (5.8).
- Migration tests: `0000` SQL hash pinned, and a lint over `drizzle/*.sql` forbidding
  `DROP COLUMN`, `DROP TABLE` and `RENAME` (additive-only, 5.10).
- `docs/data-model.md` matches the generator output, with no `[object Object]` (5.12).
- Rubric content tests on the real files: ≥ 2 active rules per category (9.2), ≥ 12 ESL
  rules covering the named topics (9.3), the field shape (9.1), and `checkLock` on the real
  lock (9.7).
- Schema-import lint/grep outside `packages/db/src/repo` (6.8); `app.system`/`withSystem`
  confined to the three repo files; the client-bundle secret/email scan (13.13, 19.4);
  no-analytics dependency check (19.4).

### Integration tests (real Postgres, 1–3 examples)

- Migration `0000` → seed heavy user → migrate `0001`+`0002` → read every row back (5.11).
- Concurrent first sign-ins racing for the last place: exactly one admitted (3.9).
- Adapter flows: magic-link create-session, Google link-after-email leaving one user (1.2,
  1.4, 1.5).

### End-to-end (Playwright, 375 px and 1440 px)

- The spec journey (Requirement 21.1): sign up with a magic link from the mail sink, land
  on `/write` empty state, sign out, sign in again, delete the account, confirm the rows
  are gone.
- Waitlist journey (21.2): sign in past `SIGNUP_CAP=3`, see `/waitlist`, raise the cap,
  see `/write`.
- Per-screen checks (8.6, 8.7): every screen renders at both widths with
  `scrollWidth ≤ innerWidth`, token colours/fonts, 44 px hit targets and a visible focus
  outline; loading/empty/error states for `/write`; `GET /api/documents` without a cookie
  returns 401 `session_expired`.

### Staging checks (Requirement 20.4, at the deploy checkpoint)

After `scripts/deploy-staging.sh` and `--seed`: sign in with Google and with a magic link,
see `/write`, sign out, delete the account; `/healthz` and the home page respond; and the
`inkwise-perf-staging` job prints the Requirement 18 p95 numbers.

### Eval (Requirement 16)

`pnpm eval grammar-sample --smoke` for task evidence (10 items, 1 run, cost pasted);
`pnpm eval grammar-sample` three times at spec close (recall ≥ 90% mean, injection 100%
every run). The rubric-hash change gives a new prompt-version string, so the first full run
misses the cache; the result file notes it.

## What is deliberately not done

- The editor UI, the library design, version history and exports (spec 02). `/write` here is
  a minimal list to prove auth, isolation and decryption end to end.
- The real review route — streaming suggestions into the editor, genre-pack tuning, Show me,
  reject reasons, the cost meter (spec 03a). The gateway's `stream()` is built and unit-
  tested, but no product route uses it yet.
- Writer-profile jobs and trait classification, and pgvector voice examples (spec 04). Only
  the `writer_profile` and `skill_state` tables and their versioning/uniqueness exist.
- The help-level thresholds and graduation (spec 05). Only the `skill_state` table that
  stores the machine's result.
- `api_token` and the MCP server (spec 06); the judge account, landing and onboarding
  (spec 07); `job_run` idempotency (the first spec that ships a job).
- A second KEK version / key rotation drill (the wrapper records and honours versions, but
  rotation is operational, not in this spec).
- Custom domains and the load balancer (spec 07); staging stays on `run.app`, and sync auth
  stays the document JWT.
- Adding DeepSeek, OpenAI or Anthropic adapters; the registry and `offeredFor` check are
  ready, but no non-Gemini model is offered until its eval and data terms are recorded.
