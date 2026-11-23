# Data model

Generated from `packages/db/src/schema/` by `pnpm db:docs`. Do not edit by hand.

Columns ending `_enc` hold AES-256-GCM ciphertext (per-user data key, see `@inkwise/core/crypto`).

| Table | user_id | workspace_id | Encrypted columns |
|---|---|---|---|
| `book` | yes | yes | title_enc |
| `document` | yes | yes | title_enc, intent_enc |
| `revision` | yes | yes | name_enc, state_enc |
| `usage_event` | nullable | — | — |
| `user` | yes | — | — |
| `user_key` | yes | — | — |
| `workspace` | yes | — | — |

## book

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id (pk) | uuid | no |  |  |
| user_id | uuid | no |  | user.id (on delete cascade) |
| workspace_id | uuid | no |  | workspace.id (on delete cascade) |
| title_enc | bytea | no |  |  |
| genre | genre | no | novel_chapter |  |
| created_at | timestamp with time zone | no | [object Object] |  |
| updated_at | timestamp with time zone | no | [object Object] |  |

## document

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id (pk) | uuid | no |  |  |
| user_id | uuid | no |  | user.id (on delete cascade) |
| workspace_id | uuid | no |  | workspace.id (on delete cascade) |
| book_id | uuid | yes |  | book.id (on delete set null) |
| position | integer | yes |  |  |
| genre | genre | no |  |  |
| platform | social_platform | yes |  |  |
| title_enc | bytea | no |  |  |
| intent_enc | bytea | yes |  |  |
| word_count | integer | no | 0 |  |
| created_at | timestamp with time zone | no | [object Object] |  |
| updated_at | timestamp with time zone | no | [object Object] |  |
| deleted_at | timestamp with time zone | yes |  |  |

Indexes: `document_user_updated_idx`

## revision

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id (pk) | uuid | no |  |  |
| user_id | uuid | no |  | user.id (on delete cascade) |
| workspace_id | uuid | no |  | workspace.id (on delete cascade) |
| document_id | uuid | no |  | document.id (on delete cascade) |
| number | integer | no |  |  |
| kind | revision_kind | no |  |  |
| origin | revision_origin | no | writer |  |
| name_enc | bytea | yes |  |  |
| state_enc | bytea | no |  |  |
| word_count | integer | no |  |  |
| created_at | timestamp with time zone | no | [object Object] |  |

Indexes: `revision_document_idx`

## usage_event

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id (pk) | uuid | no |  |  |
| user_id | uuid | yes |  | user.id (on delete set null) |
| env | env_name | no |  |  |
| route | text | no |  |  |
| model | text | no |  |  |
| prompt_version | text | no |  |  |
| tokens_in | integer | no |  |  |
| tokens_cached | integer | no |  |  |
| tokens_out | integer | no |  |  |
| tokens_thinking | integer | no |  |  |
| cost_micros | bigint | no |  |  |
| latency_ms | integer | no |  |  |
| attempts | integer | no |  |  |
| status | usage_status | no |  |  |
| created_at | timestamp with time zone | no | [object Object] |  |

Indexes: `usage_event_user_created_idx`

## user

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id (pk) | uuid | no |  |  |
| user_id | uuid | no |  |  |
| email | text | no |  |  |
| name | text | yes |  |  |
| email_verified | timestamp with time zone | yes |  |  |
| image | text | yes |  |  |
| signup_source | text | no | open |  |
| waitlisted | boolean | no | false |  |
| seeded | boolean | no | false |  |
| created_at | timestamp with time zone | no | [object Object] |  |

Indexes: `user_email_key`

## user_key

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| user_id (pk) | uuid | no |  | user.id (on delete cascade) |
| wrapped_dek | bytea | no |  |  |
| kek_version | integer | no |  |  |
| created_at | timestamp with time zone | no | [object Object] |  |

## workspace

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id (pk) | uuid | no |  |  |
| user_id | uuid | no |  | user.id (on delete cascade) |
| name | text | no | Personal |  |
| created_at | timestamp with time zone | no | [object Object] |  |
