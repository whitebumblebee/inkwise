# Data model

Generated from `packages/db/src/schema/` by `pnpm db:docs`. Do not edit by hand.

Columns ending `_enc` hold AES-256-GCM ciphertext (per-user data key, see `@inkwise/core/crypto`).

| Table | user_id | workspace_id | Encrypted columns |
|---|---|---|---|
| `account` | yes | — | — |
| `ai_spend_day` | nullable | — | — |
| `ai_spend_reservation` | nullable | — | — |
| `app_meta` | **no** | — | — |
| `book` | yes | yes | title_enc |
| `document` | yes | yes | title_enc, intent_enc |
| `genre_pack` | **no** | — | — |
| `revision` | yes | yes | name_enc, state_enc |
| `rule` | **no** | — | — |
| `session` | yes | — | — |
| `skill_state` | yes | yes | — |
| `suggestion` | yes | yes | quote_enc, what_is_wrong_enc, pointer_enc, rewrite_enc, evidence_enc |
| `usage_event` | nullable | — | — |
| `user` | yes | — | — |
| `user_key` | yes | — | — |
| `verification_token` | **no** | — | — |
| `workspace` | yes | — | — |
| `writer_profile` | yes | yes | traits_enc, summary_enc |

## account

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id (pk) | uuid | no |  |  |
| user_id | uuid | no |  | user.id (on delete cascade) |
| type | text | no |  |  |
| provider | text | no |  |  |
| provider_account_id | text | no |  |  |
| created_at | timestamp with time zone | no | now() |  |

Indexes: `account_provider_account_key`

## ai_spend_day

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id (pk) | uuid | no |  |  |
| env | env_name | no |  |  |
| day | date | no |  |  |
| scope_key | text | no |  |  |
| route | text | yes |  |  |
| user_id | uuid | yes |  | user.id (on delete cascade) |
| reserved_micros | bigint | no | 0 |  |
| settled_micros | bigint | no | 0 |  |
| updated_at | timestamp with time zone | no | now() |  |

Indexes: `ai_spend_day_scope_key`

## ai_spend_reservation

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id (pk) | uuid | no |  |  |
| env | env_name | no |  |  |
| day | date | no |  |  |
| route | text | no |  |  |
| user_id | uuid | yes |  | user.id (on delete cascade) |
| scope_keys | text[] | no |  |  |
| micros | bigint | no |  |  |
| actual_micros | bigint | yes |  |  |
| expires_at | timestamp with time zone | no |  |  |
| released_at | timestamp with time zone | yes |  |  |
| created_at | timestamp with time zone | no | now() |  |

Indexes: `ai_spend_reservation_open_idx`

## app_meta

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| key (pk) | text | no |  |  |
| value | text | no |  |  |
| updated_at | timestamp with time zone | no | now() |  |

## book

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id (pk) | uuid | no |  |  |
| user_id | uuid | no |  | user.id (on delete cascade) |
| workspace_id | uuid | no |  | workspace.id (on delete cascade) |
| title_enc | bytea | no |  |  |
| genre | genre | no | novel_chapter |  |
| created_at | timestamp with time zone | no | now() |  |
| updated_at | timestamp with time zone | no | now() |  |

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
| created_at | timestamp with time zone | no | now() |  |
| updated_at | timestamp with time zone | no | now() |  |
| deleted_at | timestamp with time zone | yes |  |  |

Indexes: `document_user_updated_idx`

## genre_pack

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id (pk) | uuid | no |  |  |
| genre | genre | no |  |  |
| version | integer | no |  |  |
| content_hash | text | no |  |  |
| body | jsonb | no |  |  |
| synced_at | timestamp with time zone | no | now() |  |

Indexes: `genre_pack_genre_content_hash_key`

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
| created_at | timestamp with time zone | no | now() |  |

Indexes: `revision_document_idx`

## rule

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id (pk) | uuid | no |  |  |
| rule_id | text | no |  |  |
| rubric_version | integer | no |  |  |
| content_hash | text | no |  |  |
| body | jsonb | no |  |  |
| retired | boolean | no |  |  |
| synced_at | timestamp with time zone | no | now() |  |

Indexes: `rule_rule_id_content_hash_key`

## session

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id (pk) | uuid | no |  |  |
| user_id | uuid | no |  | user.id (on delete cascade) |
| session_token_hash | text | no |  |  |
| expires | timestamp with time zone | no |  |  |
| created_at | timestamp with time zone | no | now() |  |

## skill_state

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id (pk) | uuid | no |  |  |
| user_id | uuid | no |  | user.id (on delete cascade) |
| workspace_id | uuid | no |  | workspace.id (on delete cascade) |
| rule_id | text | no |  |  |
| genre | genre | no |  |  |
| level | help_level | no | 1 |  |
| state | jsonb | no |  |  |
| updated_at | timestamp with time zone | no | now() |  |

Indexes: `skill_state_rule_genre_key`

## suggestion

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id (pk) | uuid | no |  |  |
| user_id | uuid | no |  | user.id (on delete cascade) |
| workspace_id | uuid | no |  | workspace.id (on delete cascade) |
| document_id | uuid | no |  | document.id (on delete cascade) |
| revision_id | uuid | no |  | revision.id (on delete cascade) |
| anchor_from | text | no |  |  |
| anchor_to | text | no |  |  |
| quote_enc | bytea | no |  |  |
| occurrence | integer | no |  |  |
| quote_hash | text | no |  |  |
| rule_id | text | no |  |  |
| category | rule_category | no |  |  |
| severity | suggestion_severity | no |  |  |
| what_is_wrong_enc | bytea | no |  |  |
| pointer_enc | bytea | no |  |  |
| rewrite_enc | bytea | yes |  |  |
| evidence_enc | bytea | yes |  |  |
| help_level | help_level | no |  |  |
| model | text | no |  |  |
| prompt_version | text | no |  |  |
| status | suggestion_status | no | open |  |
| reject_reason | reject_reason | yes |  |  |
| created_at | timestamp with time zone | no | now() |  |
| updated_at | timestamp with time zone | no | now() |  |
| resolved_at | timestamp with time zone | yes |  |  |

Indexes: `suggestion_user_revision_idx`, `suggestion_user_document_created_idx`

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
| provider_ms | integer | yes |  |  |
| attempts | integer | no |  |  |
| status | usage_status | no |  |  |
| created_at | timestamp with time zone | no | now() |  |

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
| admitted_at | timestamp with time zone | yes |  |  |
| created_at | timestamp with time zone | no | now() |  |

Indexes: `user_email_key`, `user_waitlist_idx`

## user_key

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| user_id (pk) | uuid | no |  | user.id (on delete cascade) |
| wrapped_dek | bytea | no |  |  |
| kek_version | integer | no |  |  |
| created_at | timestamp with time zone | no | now() |  |

## verification_token

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| identifier | text | no |  |  |
| token | text | no |  |  |
| expires | timestamp with time zone | no |  |  |
| created_at | timestamp with time zone | no | now() |  |

Indexes: `verification_token_identifier_expires_idx`

## workspace

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id (pk) | uuid | no |  |  |
| user_id | uuid | no |  | user.id (on delete cascade) |
| name | text | no | Personal |  |
| created_at | timestamp with time zone | no | now() |  |

## writer_profile

| Column | Type | Null | Default | References |
|---|---|---|---|---|
| id (pk) | uuid | no |  |  |
| user_id | uuid | no |  | user.id (on delete cascade) |
| workspace_id | uuid | no |  | workspace.id (on delete cascade) |
| version | integer | no |  |  |
| traits_enc | bytea | no |  |  |
| summary_enc | bytea | yes |  |  |
| created_at | timestamp with time zone | no | now() |  |

Indexes: `writer_profile_version_key`
