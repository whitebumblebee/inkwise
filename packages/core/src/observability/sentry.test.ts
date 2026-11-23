import { describe, expect, it } from "vitest";
import { SENTRY_DATA_COLLECTION, scrubEvent } from "./sentry.ts";

const DRAFT = "Ravi walked into the river city at dawn";

describe("Sentry privacy settings", () => {
  it("turns off every data category that can carry draft text", () => {
    expect(SENTRY_DATA_COLLECTION.httpBodies).toEqual([]);
    expect(SENTRY_DATA_COLLECTION.genAI).toEqual({ inputs: false, outputs: false });
    expect(SENTRY_DATA_COLLECTION.mcp).toEqual({ inputs: false, outputs: false });
    expect(SENTRY_DATA_COLLECTION.stackFrameVariables).toBe(false);
    expect(SENTRY_DATA_COLLECTION.databaseQueryData).toBe(false);
    expect(SENTRY_DATA_COLLECTION.urlQueryParams).toBe(false);
  });

  it("an error event carrying a draft in every place Sentry looks reaches Sentry without it", () => {
    const event = scrubEvent({
      message: "fine",
      request: { data: { text: DRAFT }, query_string: `q=${DRAFT}`, url: `https://app.inkwise.io/api/review?text=${encodeURIComponent(DRAFT)}` },
      breadcrumbs: [
        { category: "ui.input", message: DRAFT },
        { category: "fetch", data: { body: DRAFT } },
        { category: "console", message: DRAFT },
      ],
      extra: { doc: DRAFT },
      contexts: { editor: { selection: DRAFT }, os: { name: "macOS" } },
      exception: {
        values: [
          { value: "TypeError: x is undefined", stacktrace: { frames: [{ vars: { text: DRAFT }, context_line: `const t = "${DRAFT}"`, pre_context: [DRAFT] }] } },
        ],
      },
    });
    expect(JSON.stringify(event)).not.toContain("Ravi");
    expect(event.contexts).toEqual({ os: { name: "macOS" } });
    expect(event.breadcrumbs).toEqual([{ category: "fetch" }]);
  });
});
