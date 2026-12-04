import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { z } from "zod";
import {
  acceptModelSuggestions,
  ModelSuggestion,
} from "@inkwise/core/contracts";
import { activeRuleIds, loadRubric, type Rubric } from "@inkwise/core/rubric";
import type { Gateway, RunResult } from "../gateway.ts";
import type { PromptPart } from "../provider.ts";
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

// The repo root, resolved on call, not at import: bundlers (Next's Turbopack) leave
// `import.meta.dirname` undefined, and the web app imports `@inkwise/ai`.
const repoRoot = (): string => resolve(import.meta.dirname, "../../../..");

export interface GrammarRoute {
  prompt: PromptFile;
  rubric: Rubric;
  version: string;
  run(input: {
    target: string;
    genre: string;
    userId: string | null;
    model: string;
    /** True when the writer picked the model in settings; evals pass the model under test without it. */
    userChoice?: boolean;
  }): Promise<{
    result: RunResult<z.infer<typeof GrammarOutput>>;
    suggestions: ModelSuggestion[];
  }>;
}

export function grammarRoute(
  gateway: Gateway,
  opts: {
    promptVersion?: number;
    nonce?: () => string;
    /** Defaults to the repo's rubric/. Tests point it at a temp copy. */
    rubricDir?: string;
  } = {},
): GrammarRoute {
  const prompt = loadPrompt(
    resolve(repoRoot(), "prompts"),
    "grammar",
    opts.promptVersion ?? 1,
  );
  const rubric = loadRubric(opts.rubricDir ?? resolve(repoRoot(), "rubric"));
  const version = promptVersion(prompt, rubric.hash);
  // Active (not retired) correctness rules only: the prompt lists them and acceptance
  // drops any other rule id (Requirement 11.6).
  const active = activeRuleIds(rubric);
  const rules = [...rubric.rules.values()].filter(
    (r) => r.category === "correctness" && active.has(r.id),
  );
  const ruleIds = new Set(rules.map((r) => r.id));
  // Rendered once and sorted, so the prefix is byte-identical across calls (prefix caching).
  const rulesText = rules
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((r) => `- ${r.id}: ${r.means} Signs: ${r.signs.join(" ")}`)
    .join("\n");
  const nonce = opts.nonce ?? (() => randomBytes(4).toString("hex"));
  // The template (unchanged, so its lock hash is too) split into one section per part.
  // The sections concatenate to the template, so the parts' text joined is byte-identical
  // to rendering the whole template at once.
  const [rubricSection, genreSection, targetSection] = templateSections(
    prompt.template,
    ["rules", "genre", "target"],
  ) as [string, string, string];
  const rubricPart: PromptPart = {
    kind: "rubric",
    text: render(rubricSection, { rules: rulesText }),
  };

  return {
    prompt,
    rubric,
    version,
    async run({ target, genre, userId, model, userChoice }) {
      // Stable first (prefix caching): system, rubric, genre; the target last.
      const parts: PromptPart[] = [
        { kind: "system", text: prompt.system },
        rubricPart,
        { kind: "genre", text: render(genreSection, { genre }) },
        {
          kind: "target",
          text: render(targetSection, {
            target: dataBlock("target", nonce(), target),
          }),
        },
      ];
      const result = await gateway.run({
        route: "grammar",
        userId,
        model,
        ...(userChoice ? { userChoice } : {}),
        promptVersion: version,
        parts,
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

/**
 * Splits a template into consecutive sections, one per placeholder, in order. Each section
 * runs from the end of the previous one through its placeholder and the newlines after it
 * (so the next section starts with its label); the last runs to the end. The sections concatenate back to the template exactly.
 */
export function templateSections(
  template: string,
  placeholders: readonly string[],
): string[] {
  const sections: string[] = [];
  let start = 0;
  placeholders.forEach((name, i) => {
    const token = `{{${name}}}`;
    const at = template.indexOf(token, start);
    if (at < 0) {
      throw new Error(`template has no {{${name}}} after the previous section`);
    }
    let end = at + token.length;
    if (i === placeholders.length - 1) end = template.length;
    else while (template[end] === "\n") end++;
    sections.push(template.slice(start, end));
    start = end;
  });
  return sections;
}
