# AI providers and their data terms

A model is offered to writers only after (1) it passes the route's eval at the current
prompt version and (2) its provider's terms below say prompts and outputs are not used for
training. Re-check the terms before adding a model and at spec close.

| Provider | Product | Training on our data | Retention | Checked | Source |
|---|---|---|---|---|---|
| Google | Gemini Developer API, **paid tier** (AI Studio key on a billed project) | Not used to improve products on Paid Services | Kept for a limited time for abuse monitoring | 23 Nov 2026 | [ai.google.dev/gemini-api/docs/zdr](https://ai.google.dev/gemini-api/docs/zdr) |
| Google | Gemini Developer API, free tier | **May be used for training** outside the EEA, Switzerland and the UK. Never used by Inkwise | — | 23 Nov 2026 | [Gemini API terms](https://ai.google.dev/gemini-api/terms) |
| DeepSeek | — | not checked yet | — | — | — |
| OpenAI | — | not checked yet | — | — | — |
| Anthropic | — | not checked yet | — | — | — |

The Google Cloud $300 trial credit does not pay for the Gemini Developer API; it can pay for
the same models through Agent Platform (formerly Vertex AI)
([Firebase AI Logic pricing](https://firebase.google.com/docs/ai-logic/pricing)).
