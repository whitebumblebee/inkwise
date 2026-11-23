---
inclusion: fileMatch
fileMatchPattern: "apps/web/src/mcp/**"
---

# Inkwise MCP server: rules and pitfalls

Check the official MCP TypeScript SDK docs through Context7 before writing code. The MCP
specification version 2026-07-28 made the protocol stateless (no `initialize` handshake,
no `Mcp-Session-Id`; routing headers required). Confirm which spec version the SDK
release we pin implements, and support what Kiro and the demo AI tool send.

## Shape
- Served by apps/web at `app.inkwise.io/mcp`, streamable HTTP transport.
- Three tools only: `review_draft`, `get_voice_profile`, `get_rules`. Each has a Zod input
  schema with length limits (a draft ≤ 20,000 characters) and a structured output.
- `review_draft` calls the same review code as the editor (`@inkwise/ai` gateway, same
  prompts, same usage metering, same caps). No second implementation.

## Auth, limits and isolation
- Bearer `api_token` (kind `mcp`), stored as a hash, revocable from settings, scoped to
  one user. Every tool resolves the user from the token and uses `db.forUser`.
- Rate-limited per token (per minute) and metered (usage_event with `route=mcp_*`).
- A test proves token A can't read user B's profile, rules or drafts.

## Injection
Drafts sent by another AI tool are untrusted. They go into the same data blocks as
editor text and never change instructions. `get_voice_profile` returns the profile summary
and traits, never raw evidence quotes from other documents unless the user enabled it.

## Errors
Return MCP tool errors with specific messages ("Daily AI limit reached; resets at 00:00 UTC",
"Token revoked") and never include document text in error data.
