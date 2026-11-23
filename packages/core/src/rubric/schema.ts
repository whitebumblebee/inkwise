import { z } from "zod";

/** The six categories every rule belongs to (vision.md "The rules"). */
export const CATEGORIES = [
  "idea",
  "specificity",
  "repetition",
  "reader",
  "readability",
  "correctness",
] as const;
export const Category = z.enum(CATEGORIES);
export type Category = z.infer<typeof Category>;

/** The seven document genres (brief 01). Social posts have a platform sub-kind. */
export const GENRES = [
  "script",
  "blog",
  "social_post",
  "novel_chapter",
  "short_story",
  "technical",
  "email",
] as const;
export const Genre = z.enum(GENRES);
export type Genre = z.infer<typeof Genre>;

/** Rule ids are permanent: lowercase words joined by hyphens, e.g. "name-the-thing". */
export const RuleId = z
  .string()
  .regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/, "rule id must be kebab-case");

const nonEmpty = z.string().trim().min(1);

export const Rule = z
  .object({
    id: RuleId,
    title: nonEmpty.max(60),
    category: Category,
    /** What the rule means, one or two sentences. */
    means: nonEmpty.max(400),
    /** Observable signs that the rule is broken. */
    signs: z.array(nonEmpty.max(200)).min(1),
    /** How Inkwise explains a broken rule to the writer. */
    explain: nonEmpty.max(400),
    /** The short lesson shown in the card. `{quote}` is replaced with the writer's words. */
    lesson: nonEmpty.max(300),
    /** Core rules count towards graduation in a genre. */
    core: z.boolean(),
    /** Common among writers whose first language isn't English. */
    esl: z.boolean().default(false),
    examples: z
      .array(z.object({ before: nonEmpty, after: nonEmpty }).strict())
      .min(1),
    retired: z.boolean().default(false),
  })
  .strict();
export type Rule = z.infer<typeof Rule>;

export const RulesFile = z
  .object({
    version: z.number().int().positive(),
    rules: z.array(Rule).min(1),
  })
  .strict()
  .superRefine((file, ctx) => {
    const seen = new Set<string>();
    file.rules.forEach((rule, i) => {
      if (seen.has(rule.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["rules", i, "id"],
          message: `duplicate rule id "${rule.id}"`,
        });
      }
      seen.add(rule.id);
    });
    for (const category of CATEGORIES) {
      if (!file.rules.some((r) => r.category === category && !r.retired)) {
        ctx.addIssue({
          code: "custom",
          path: ["rules"],
          message: `no active rule in category "${category}"`,
        });
      }
    }
  });
export type RulesFile = z.infer<typeof RulesFile>;

export const Strictness = z.enum(["off", "gentle", "normal", "strict"]);

export const GenrePack = z
  .object({
    genre: Genre,
    version: z.number().int().positive(),
    rules: z.record(RuleId, z.object({ strictness: Strictness }).strict()),
    allow: z.array(nonEmpty).default([]),
    limits: z
      .object({
        max_chars: z.number().int().positive().optional(),
        words_per_minute: z.number().int().positive().optional(),
      })
      .strict()
      .default({}),
  })
  .strict();
export type GenrePack = z.infer<typeof GenrePack>;
