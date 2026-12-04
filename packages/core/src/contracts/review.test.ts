import { describe, expect, it } from "vitest";
import { REVIEW_STATUS_COPY, ReviewResponse, ReviewStatus } from "./index.ts";

const suggestion = {
  id: "0b9f2c1e-6a4d-4e8b-9c3f-2d1a5e7b8c90",
  document_id: "1c8e3d2f-7b5a-4f9c-8d4e-3e2b6f8c9da1",
  revision_id: "2d7f4e3a-8c6b-4a0d-9e5f-4f3c7a9daeb2",
  rule_id: "than-then",
  category: "correctness",
  severity: "medium",
  quote: "more comments then",
  occurrence: 1,
  quote_hash: "a".repeat(64),
  anchor_from: "AQID",
  anchor_to: "BAUG",
  what_is_wrong: "This compares two things, so it needs “than”.",
  pointer: "Look at the word after “more comments”.",
  help_level: 1,
  model: "gemini-4-neon",
  prompt_version: "grammar@v1+abcd1234",
};

describe("ReviewStatus (Requirement 11.2)", () => {
  it("has exactly ok, will_retry, blocked and over_budget", () => {
    expect(ReviewStatus.options).toEqual(["ok", "will_retry", "blocked", "over_budget"]);
  });

  it("shows the exact user-facing copy for each non-ok status", () => {
    expect(REVIEW_STATUS_COPY.will_retry).toBe("Suggestions will retry");
    expect(REVIEW_STATUS_COPY.blocked).toBe("Inkwise can't review this passage");
    expect(REVIEW_STATUS_COPY.over_budget).toBe("Suggestions are paused until tomorrow");
    expect(Object.keys(REVIEW_STATUS_COPY).sort()).toEqual(
      ["blocked", "over_budget", "will_retry"],
    );
  });
});

describe("ReviewResponse (Requirements 11.2, 11.8)", () => {
  it("accepts a status with its suggestions", () => {
    const parsed = ReviewResponse.parse({ status: "ok", suggestions: [suggestion] });
    expect(parsed.suggestions).toHaveLength(1);
    expect(
      ReviewResponse.parse({ status: "will_retry", suggestions: [], retry_after_ms: 5000 })
        .retry_after_ms,
    ).toBe(5000);
  });

  it("rejects an unknown status", () => {
    expect(ReviewResponse.safeParse({ status: "error", suggestions: [] }).success).toBe(false);
  });

  it("rejects an unknown field on the response and on a suggestion", () => {
    expect(
      ReviewResponse.safeParse({ status: "ok", suggestions: [], debug: "x" }).success,
    ).toBe(false);
    expect(
      ReviewResponse.safeParse({ status: "ok", suggestions: [{ ...suggestion, extra: 1 }] })
        .success,
    ).toBe(false);
  });

  it("rejects more than 50 suggestions and a non-positive retry delay", () => {
    expect(
      ReviewResponse.safeParse({ status: "ok", suggestions: Array(51).fill(suggestion) })
        .success,
    ).toBe(false);
    expect(
      ReviewResponse.safeParse({ status: "will_retry", suggestions: [], retry_after_ms: 0 })
        .success,
    ).toBe(false);
  });
});
