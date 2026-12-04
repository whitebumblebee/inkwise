import { describe, expect, it } from "vitest";
import { createLogger, LOG_FIELDS, SAFE_VALUE } from "./logger.ts";

const DRAFT = "Ravi walked into the river city at dawn";

function capture() {
  const lines: string[] = [];
  const log = createLogger((line) => lines.push(line));
  const parsed = () => lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  return { log, lines, parsed };
}

describe("createLogger", () => {
  it("writes one JSON line with severity, msg and allowed safe values", () => {
    const { log, lines, parsed } = capture();
    log.info("ai_call", {
      request_id: "req_01HZX9",
      user_id: "0b6c2f1e-6a4e-4b8e-9b1a-2f0e4c7d9a10",
      route: "grammar",
      model: "gemini-4-neon",
      prompt_version: "v3",
      duration_ms: 412,
      count: 0,
      status: "ok",
      http_status: 200,
    });
    expect(lines).toHaveLength(1);
    expect(parsed()[0]).toEqual({
      severity: "INFO",
      msg: "ai_call",
      request_id: "req_01HZX9",
      user_id: "0b6c2f1e-6a4e-4b8e-9b1a-2f0e4c7d9a10",
      route: "grammar",
      model: "gemini-4-neon",
      prompt_version: "v3",
      duration_ms: 412,
      count: 0,
      status: "ok",
      http_status: 200,
    });
  });

  it("keeps booleans and path-like routes", () => {
    const { log, parsed } = capture();
    log.info("request", { route: "/api/review/stream", status: true });
    expect(parsed()[0]).toEqual({
      severity: "INFO",
      msg: "request",
      route: "/api/review/stream",
      status: true,
    });
  });

  it("drops keys outside LOG_FIELDS", () => {
    const { log, lines } = capture();
    log.info("request", { route: "grammar", text: DRAFT, body: "x" } as never);
    expect(lines[0]).not.toContain("text");
    expect(lines[0]).not.toContain("body");
    expect(lines[0]).not.toContain("Ravi");
    expect(JSON.parse(lines[0]!)).toEqual({
      severity: "INFO",
      msg: "request",
      route: "grammar",
    });
  });

  it("does not read inherited keys", () => {
    const { log, parsed } = capture();
    const fields = Object.create({ user_id: "inherited" }) as Record<string, string>;
    log.info("request", fields);
    expect(parsed()[0]).toEqual({ severity: "INFO", msg: "request" });
  });

  it("replaces a sentence value with [dropped]", () => {
    const { log, lines, parsed } = capture();
    log.info("request", { route: DRAFT, code: "line one\nline two" });
    expect(lines[0]).not.toContain("Ravi");
    expect(parsed()[0]).toEqual({
      severity: "INFO",
      msg: "request",
      route: "[dropped]",
      code: "[dropped]",
    });
  });

  it("replaces a string longer than 80 characters with [dropped]", () => {
    const { log, parsed } = capture();
    log.info("request", { request_id: "a".repeat(80), route: "a".repeat(81) });
    expect(parsed()[0]).toMatchObject({ request_id: "a".repeat(80), route: "[dropped]" });
  });

  it("replaces non-finite numbers and objects with [dropped]", () => {
    const { log, parsed } = capture();
    log.info("perf", {
      duration_ms: Number.NaN,
      count: Number.POSITIVE_INFINITY,
      route: { text: DRAFT } as never,
    });
    expect(parsed()[0]).toEqual({
      severity: "INFO",
      msg: "perf",
      duration_ms: "[dropped]",
      count: "[dropped]",
      route: "[dropped]",
    });
  });

  it("drops a message outside the LogMsg union", () => {
    const { log, lines, parsed } = capture();
    log.info(DRAFT as never);
    expect(lines[0]).not.toContain("Ravi");
    expect(parsed()[0]).toEqual({ severity: "INFO", msg: "[dropped]" });
  });

  it("reduces an error to its type and code, never its message", () => {
    const { log, lines, parsed } = capture();
    const err = Object.assign(new TypeError(`could not parse: ${DRAFT}`), {
      code: "keys_unavailable",
    });
    log.error("job_failed", { job: "/tasks/profile" }, err);
    expect(lines[0]).not.toContain("Ravi");
    expect(lines[0]).not.toContain("parse");
    expect(parsed()[0]).toEqual({
      severity: "ERROR",
      msg: "job_failed",
      job: "/tasks/profile",
      error: "TypeError:keys_unavailable",
    });
  });

  it("uses unknown for an error without a safe code, and for non-errors", () => {
    const { log, parsed } = capture();
    log.error("job_failed", {}, new Error(DRAFT));
    log.error("job_failed", {}, Object.assign(new Error("x"), { code: DRAFT }));
    log.error("job_failed", {}, DRAFT);
    log.error("job_failed", {}, { name: DRAFT, message: DRAFT });
    expect(parsed().map((l) => l.error)).toEqual([
      "Error:unknown",
      "Error:unknown",
      "unknown:unknown",
      "unknown:unknown",
    ]);
  });

  it("reduces an error passed as a field value to type and code", () => {
    const { log, lines, parsed } = capture();
    log.error("decrypt_failed", { code: new RangeError(DRAFT) as never });
    expect(lines[0]).not.toContain("Ravi");
    expect(parsed()[0]).toMatchObject({ code: "RangeError:unknown" });
  });

  it("exposes the design's field allow-list and safe pattern", () => {
    expect(LOG_FIELDS).toContain("user_id");
    expect(LOG_FIELDS).not.toContain("text");
    expect(SAFE_VALUE.test("gemini-4-neon")).toBe(true);
    expect(SAFE_VALUE.test("two words")).toBe(false);
  });
});
