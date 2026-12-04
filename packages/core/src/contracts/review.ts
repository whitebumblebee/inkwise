import { z } from "zod";
import { Suggestion } from "./suggestion.ts";

/**
 * The outcome of one review request (Requirement 11.2). Anything but `ok` is shown to the
 * writer with the copy below, never as an error page.
 */
export const ReviewStatus = z.enum(["ok", "will_retry", "blocked", "over_budget"]);
export type ReviewStatus = z.infer<typeof ReviewStatus>;

export const ReviewResponse = z
  .object({
    status: ReviewStatus,
    suggestions: z.array(Suggestion).max(50),
    retry_after_ms: z.number().int().positive().optional(),
  })
  .strict();
export type ReviewResponse = z.infer<typeof ReviewResponse>;

/** User-facing copy for each non-ok status. */
export const REVIEW_STATUS_COPY = {
  will_retry: "Suggestions will retry",
  blocked: "Inkwise can't review this passage",
  over_budget: "Suggestions are paused until tomorrow",
} as const satisfies Record<Exclude<ReviewStatus, "ok">, string>;
