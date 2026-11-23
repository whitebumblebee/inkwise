import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { z } from "zod";
import {
  acceptModelSuggestions,
  ModelSuggestion,
} from "@inkwise/core/contracts";
import { loadRubric, type Rubric } from "@inkwise/core/rubric";
import type { Gateway, RunResult } from "../gateway.ts";
import {
  dataBlock,
  loadPrompt,
  promptVersion,
  render,
  type PromptFile,
} from "../prompts/index.ts";

/**
 * The grammar route (Session 0 version, used by the sample eval). Spec 03 owns the real
 * review route: streaming, genre packs, help levels, profile and context.
 */
export const GrammarOutput = z.object({
  suggestions: z.array(z.unknown()).max(10),
});

const JSON_SCHEMA = {
  type: "object",
  properties: {
    suggestions: {
      type: "array",
      maxItems: 10,
      items: {
        type: "object",
        properties: {
          rule_id: { type: "string" },
          quote: { type: "string" },
          occurrence: { type: "integer", minimum: 1 },
          severity: { type: "string", enum: ["low", "medium", "high"] },
          what_is_wrong: { type: "string" },
          pointer: { type: "string" },
        },
        required: [
          "rule_id",
          "quote",
          "occurrence",
          "severity",
          "what_is_wrong",
          "pointer",
        ],
      },
    },
  },
  required: ["suggestions"],
};

const ROOT = resolve(import.meta.dirname, "../../../..");

export interface GrammarRoute {
  prompt: PromptFile;
  rubric: Rubric;
  version: string;
  run(input: {
    target: string;
    genre: string;
    userId: string | null;
    model: string;
  }): Promise<{
    result: RunResult<z.infer<typeof GrammarOutput>>;
    suggestions: ModelSuggestion[];
  }>;
}

export function grammarRoute(
  gateway: Gateway,
  opts: { promptVersion?: number; nonce?: () => string } = {},
): GrammarRoute {
  const prompt = loadPrompt(
    resolve(ROOT, "prompts"),
    "grammar",
    opts.promptVersion ?? 1,
  );
  const rubric = loadRubric(resolve(ROOT, "rubric"));
  const version = promptVersion(prompt, rubric.hash);
  const rules = [...rubric.rules.values()].filter(
    (r) => r.category === "correctness" && !r.retired,
  );
  const ruleIds = new Set(rules.map((r) => r.id));
  // Rendered once and sorted, so the prefix is byte-identical across calls (prefix caching).
  const rulesText = rules
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((r) => `- ${r.id}: ${r.means} Signs: ${r.signs.join(" ")}`)
    .join("\n");
  const nonce = opts.nonce ?? (() => randomBytes(4).toString("hex"));

  return {
    prompt,
    rubric,
    version,
    async run({ target, genre, userId, model }) {
      // The template puts the target last, so everything before it is a stable prefix.
      const text = render(prompt.template, {
        rules: rulesText,
        genre,
        target: dataBlock("target", nonce(), target),
      });
      const result = await gateway.run({
        route: "grammar",
        userId,
        model,
        promptVersion: version,
        system: prompt.system,
        parts: [text],
        schema: GrammarOutput,
        jsonSchema: JSON_SCHEMA,
        thinking: prompt.meta.thinking,
        maxOutputTokens: prompt.meta.max_output_tokens,
        timeoutMs: prompt.meta.timeout_ms,
      });
      const suggestions =
        result.status === "ok"
          ? acceptModelSuggestions(target, ruleIds, result.data.suggestions)
          : [];
      return { result, suggestions };
    },
  };
}
