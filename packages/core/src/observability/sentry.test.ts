import { describe, expect, it } from "vitest";
import { KeysUnavailableError } from "../crypto/kms.ts";
import { errorSummary } from "./logger.ts";
import { SENTRY_DATA_COLLECTION, scrubEvent } from "./sentry.ts";

const DRAFT = "Ravi walked into the river city at dawn";

describe("Sentry privacy settings", () => {
  it("turns off every data category that can carry draft text", () => {
    expect(SENTRY_DATA_COLLECTION.httpBodies).toEqual([]);
    expect(SENTRY_DATA_COLLECTION.genAI).toEqual({
      inputs: false,
      outputs: false,
    });
    expect(SENTRY_DATA_COLLECTION.mcp).toEqual({
      inputs: false,
      outputs: false,
    });
    expect(SENTRY_DATA_COLLECTION.stackFrameVariables).toBe(false);
    expect(SENTRY_DATA_COLLECTION.databaseQueryData).toBe(false);
    expect(SENTRY_DATA_COLLECTION.urlQueryParams).toBe(false);
  });

  it("an error event carrying a draft in every place Sentry looks reaches Sentry without it", () => {
    const event = scrubEvent({
      message: "fine",
      request: {
        data: { text: DRAFT },
        query_string: `q=${DRAFT}`,
        url: `https://app.inkwise.io/api/review?text=${encodeURIComponent(DRAFT)}`,
      },
      breadcrumbs: [
        { category: "ui.input", message: DRAFT },
        { category: "fetch", data: { body: DRAFT } },
        { category: "console", message: DRAFT },
      ],
      extra: { doc: DRAFT },
      contexts: { editor: { selection: DRAFT }, os: { name: "macOS" } },
      exception: {
        values: [
          {
            value: "TypeError: x is undefined",
            stacktrace: {
              frames: [
                {
                  vars: { text: DRAFT },
                  context_line: `const t = "${DRAFT}"`,
                  pre_context: [DRAFT],
                },
              ],
            },
          },
        ],
      },
    });
    expect(JSON.stringify(event)).not.toContain("Ravi");
    expect(event.contexts).toEqual({ os: { name: "macOS" } });
    expect(event.breadcrumbs).toEqual([{ category: "fetch" }]);
  });
});

describe("exception messages in Sentry events (Requirement 19.2)", () => {
  it("replaces a message holding a draft sentence with Error:unknown", () => {
    const err = new Error(`could not parse "${DRAFT}"`);
    const event = scrubEvent(
      { exception: { values: [{ type: "Error", value: err.message }] } },
      { originalException: err },
    );
    expect(event.exception?.values?.[0]?.value).toBe("Error:unknown");
    expect(JSON.stringify(event)).not.toContain("Ravi");
  });

  it("keeps the class and code of an Inkwise error", () => {
    const err = new KeysUnavailableError("unavailable", "unwrap", 14);
    const event = scrubEvent(
      { exception: { values: [{ type: err.name, value: err.message }] } },
      { originalException: err },
    );
    expect(event.exception?.values?.[0]?.value).toBe(
      "KeysUnavailableError:keys_unavailable",
    );
  });

  it("agrees with the logger's errorSummary", () => {
    const err = Object.assign(new TypeError(DRAFT), { code: "bad_input" });
    const event = scrubEvent(
      { exception: { values: [{ type: err.name, value: err.message }] } },
      { originalException: err },
    );
    expect(event.exception?.values?.[0]?.value).toBe(errorSummary(err));
  });

  it("replaces every value in a cause chain, and works without a hint", () => {
    const cause = new KeysUnavailableError("integrity", "wrap");
    const outer = new Error(DRAFT, { cause });
    // Sentry's linkedErrors order: the root cause first, the captured error last.
    const values = [
      { type: cause.name, value: cause.message },
      { type: outer.name, value: outer.message },
    ];
    const withHint = scrubEvent(
      { exception: { values: values.map((v) => ({ ...v })) } },
      { originalException: outer },
    );
    expect(withHint.exception?.values?.map((v) => v.value)).toEqual([
      "KeysUnavailableError:keys_unavailable",
      "Error:unknown",
    ]);
    const noHint = scrubEvent({
      exception: { values: values.map((v) => ({ ...v })) },
    });
    expect(noHint.exception?.values?.map((v) => v.value)).toEqual([
      "KeysUnavailableError:unknown",
      "Error:unknown",
    ]);
  });

  it("leaves no part of the draft anywhere in a full scrubbed event", () => {
    const err = new Error(`Unexpected token in "${DRAFT}"`);
    const event = scrubEvent(
      {
        message: "fine",
        request: { data: DRAFT, url: `https://app.inkwise.io/d?t=${DRAFT}` },
        breadcrumbs: [
          { category: "fetch", message: DRAFT, data: { body: DRAFT } },
        ],
        extra: { draft: DRAFT },
        contexts: { Error: { draft: DRAFT }, os: { name: "macOS" } },
        exception: {
          values: [
            {
              // A type that isn't an identifier (e.g. a thrown string) is not kept either.
              type: DRAFT,
              value: err.message,
              stacktrace: {
                frames: [{ vars: { t: DRAFT }, context_line: DRAFT }],
              },
            },
          ],
        },
      },
      { originalException: err },
    );
    const serialised = JSON.stringify(event);
    for (const word of DRAFT.split(" ").filter((w) => w.length > 3)) {
      expect(serialised).not.toContain(word);
    }
    expect(event.exception?.values?.[0]).toMatchObject({
      type: "unknown",
      value: "unknown:unknown",
    });
  });
});
