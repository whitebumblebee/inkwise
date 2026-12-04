import { describe, expect, it } from "vitest";
import { KeysUnavailableError } from "@inkwise/core/crypto";
import { createLogger } from "@inkwise/core/observability";
import { RepoWriteError } from "@inkwise/db";
import { apiError, errorResponse } from "./errors.ts";

// Requirement 7.9 and the failure-modes table: error bodies are fixed codes, nothing echoed.
function capture() {
  const lines: string[] = [];
  return { lines, log: createLogger((l) => lines.push(l)) };
}

describe("errorResponse", () => {
  it("maps KeysUnavailableError to 503 keys_unavailable with no key material", async () => {
    const { lines, log } = capture();
    const res = errorResponse(new KeysUnavailableError("unavailable", "unwrap", 14), log, "/api/documents");
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "keys_unavailable" });
    expect(text).not.toMatch(/kms|unwrap|code 14/i);
    expect(lines.map((l) => JSON.parse(l))).toEqual([
      {
        severity: "ERROR",
        msg: "keys_unavailable",
        route: "/api/documents",
        http_status: 503,
        error: "KeysUnavailableError:keys_unavailable",
      },
    ]);
  });

  it.each([
    ["an Error carrying draft text", new Error("The draft says: my secret plan for Tuesday")],
    ["a repo failure", new RepoWriteError("documents.list", "57P01")],
    ["a thrown string", "my secret plan for Tuesday"],
  ])("maps %s to 500 internal_error and echoes nothing", async (_label, thrown) => {
    const { lines, log } = capture();
    const res = errorResponse(thrown, log);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "internal_error" });
    expect(text.toLowerCase()).not.toContain("something went wrong");
    expect(text).not.toContain("secret plan");
    expect(lines.join("\n")).not.toContain("secret plan");
    expect(JSON.parse(lines[0]!)).toMatchObject({ severity: "ERROR", msg: "request", http_status: 500 });
  });
});

describe("apiError", () => {
  it.each([
    ["session_expired", 401],
    ["waitlisted", 403],
    ["keys_unavailable", 503],
    ["internal_error", 500],
  ] as const)("%s is HTTP %i with body { error: code }", async (code, status) => {
    const res = apiError(code);
    expect(res.status).toBe(status);
    expect(res.headers.get("Content-Type")).toMatch(/^application\/json/);
    expect(await res.json()).toEqual({ error: code });
  });
});
