# Session notes

Kept by the agent during a session and by the Pre Compaction hook. Read after compaction.

## Decisions

- Session 0 proposal approved (23 Nov): implicit prefix caching; Neon vs Hydrogen compared in 03a; smoke evals use Hydrogen standard API, full evals Batch; caps in `packages/ai/src/budget.config.ts`; AI billed outside the GCP credit; sync on Cloud Run, request-based billing, store on last disconnect, server-confirmed "Synced"; load balancer + domains in spec 07; doc schema and signup cap move into 01; brief 03 splits into 03a/03b; signup cap 200.
- Writers choose the grammar model among models that passed the grammar eval (`offeredFor` in `packages/ai/src/models.ts`).
- Neon moved to AWS ap-southeast-1 (Singapore); Google Cloud runs in asia-southeast1.
- Org policy blocks `allUsers`; public Cloud Run services use `--no-invoker-iam-check`.
- Cloud Run reserves `/healthz`-style paths: sync and jobs use `/health`.

## Open questions

- Product owner: add `staging-database-url` (Neon staging, pooled), `staging-gemini-api-key` (paid tier), `staging-sentry-dsn` and the OAuth/Resend secrets.
- Product owner: install `infra/kiro/mcp.json` into `.kiro/settings/mcp.json` (Kiro blocks the agent from writing settings).
- Product owner: install the Neon, Google Cloud/Firebase and Postman powers from the panel.
- Billing budget alerts (50% / 90% of the $300 credit) need the billing account; not created yet.
