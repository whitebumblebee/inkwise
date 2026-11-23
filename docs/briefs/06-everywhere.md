# Brief 06: Everywhere (browser extension and MCP server)

## Who and why
Posts and emails are written in Gmail, LinkedIn and X, and more and more in AI tools.
The writer's voice and rules should come along.

## User stories
- I install the Chrome extension, sign in, and get the same suggestions in Gmail compose,
  the LinkedIn post box and X compose, shaped by my profile and help levels.
- I send any draft to my Inkwise library with one click.
- I connect the Inkwise MCP server to another AI tool, which can then ask Inkwise to review
  a draft, or fetch my voice summary and the rules, so its writing sounds like me without slop.

## Done when
- Manifest V3 extension; works in Gmail compose, LinkedIn's post editor and X compose.
  Suggestions stay attached while typing. A per-site on/off switch; text is sent only when on.
- If a site's markup changes, the extension falls back to "open in Inkwise" instead of breaking the page.
- Never reads text outside the compose box.
- The MCP server exposes three tools: review_draft, get_voice_profile, get_rules. It
  authenticates per user with a revocable token, and is rate-limited and metered.
- Playwright tests against saved copies of each site's editor markup; a manual checklist for live sites.

## Out of scope
Firefox and Safari, Google Docs.
