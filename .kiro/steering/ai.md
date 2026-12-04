---
inclusion: fileMatch
fileMatchPattern: ["packages/ai/**", "prompts/**", "rubric/**"]
---

# AI gateway, prompts and rubric: rules and pitfalls

Check the Google Gen AI SDK (`@google/genai`) docs through Context7 before calling it.

## The gateway (packages/ai)
- It is the only code that imports a provider SDK. Every call goes through
  `gateway.run({ env, route, userId, input })` and writes exactly one usage_event, on
  success and on failure: route, model, prompt_version, tokens_in, tokens_cached,
  tokens_out, tokens_thinking, cost_micros, latency_ms, status, env. Never any text.
- **Budget first:** reserve the worst-case cost (`maxOutputTokens` × output price + input)
  against `ai_spend_day` for env, route and user before calling; settle the real cost
  after. Over a cap, throw `BudgetExceededError` and do not call the model. Caps live in
  `packages/ai/src/budget.config.ts`.
- **Models** come from the registry `packages/ai/src/models.ts`: id, provider, prices per
  million tokens (input, cached input, output; thinking bills as output), supported
  thinking levels, and `offeredFor` per route with the prompt version it passed. A model
  not in the registry cannot be called. The writer's grammar model is validated against
  `offeredFor.grammar`.
- **Thinking level is always explicit.** Gemini 4 Neon supports LOW, MEDIUM, HIGH (default),
  XHIGH. `MINIMAL` and `thinkingBudget` return HTTP 400. Penalty parameters and
  `candidateCount > 1` also return 400 on Neon.
- **Structured output:** `responseMimeType: "application/json"` + `responseJsonSchema` from
  the route's Zod schema. Validate every response with Zod; one retry on invalid output,
  then drop and record `status=invalid_output`.
- **Timeouts and retries:** per-route timeout (Gemini API rejects `httpOptions.timeout`
  below `10_000` ms with HTTP 400 `INVALID_ARGUMENT: Minimum allowed deadline is 10s`;
  `GeminiProvider` clamps the server deadline to `>= 10_000` ms and enforces shorter
  deadlines via `AbortSignal.timeout`); retry 429 and 5xx with jittered backoff only while
  time remains. Provider down → the caller shows "Suggestions will retry", never an error page.
- **Safety blocks** (fiction has violence): use the most permissive safety settings the API
  allows; a blocked response becomes `status=blocked` and "Inkwise can't review this
  passage". It is not an error.
- **Cost** is computed from `usageMetadata`: `promptTokenCount` (includes cached),
  `cachedContentTokenCount`, `candidatesTokenCount`, `thoughtsTokenCount`. Store integer
  micro-dollars.
- **Paid tier only.** No free-tier keys in any environment. Keys come from Secret Manager
  (deployed) or `.env.local` (local), never from code, never sent to a browser or extension.

## Prompts (prompts/)
- One file per version: `prompts/<route>/v<N>.md` with front matter: `route`, `version`,
  `models`, `thinking`, `schema`, `eval`. A version is immutable once an eval result
  references it. Change → new file, bump `active` in the route config, run the eval, paste
  before and after numbers.
- `prompt_version = <route>@v<N>+<sha8>`; the hash covers the template, the rubric slice and
  the genre pack it renders. `prompts/prompts.lock.json` records every hash; the lock test
  fails if a file changed without a new version.
- Layout, stable to volatile (prefix caching): system → rubric slice → genre pack →
  profile summary + help levels → voice examples → context → target. Never put per-request
  data above shared parts.
- Writing prompts: follow the `prompt-writing` steering (auto-loads).

## Rubric (rubric/)
- `rules.yaml` is the source of truth for every rule: `id`, `category` (idea, specificity,
  repetition, reader, readability, correctness), `means`, `signs`, `explain`, `lesson`,
  `core` (counts for graduation), and `esl` (common among writers whose first language
  isn't English). Written in our own words; never copied from a style guide.
- Rule ids are stable forever (suggestions and skill states reference them). Retire a rule
  with `retired: true`; never delete or reuse an id.
- Genre packs `genres/<genre>.yaml` reference rule ids only, with `strictness`, `allow`
  (what the genre permits) and `limits`.
- The schema test (`pnpm test:rubric`) runs on every save of these files (hook).
- Lessons and "The rule" text shown in cards come from this data, not from model output.
