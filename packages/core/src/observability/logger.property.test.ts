// Feature: 01-foundation, Property 23: The logger drops everything outside the allow-list
//
// For all field objects (arbitrary keys including `__proto__` and inherited allow-listed
// keys; arbitrary values including unicode sentences, nested objects, arrays, NaN and
// Infinity, and errors with arbitrary messages), every line `createLogger().info/error`
// emits is one JSON object whose keys are within {severity, msg, error} ∪ LOG_FIELDS,
// whose msg is in the closed LogMsg union or `[dropped]`, whose string values all match
// SAFE_VALUE or equal `[dropped]`, and which contains no generated secret sentence or
// error message anywhere.
//
// **Validates: Requirements 19.1**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  createLogger,
  DROPPED,
  LOG_FIELDS,
  LOG_MSGS,
  SAFE_VALUE,
  type LogFields,
  type LogMsg,
} from "./logger.ts";

const ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "severity",
  "msg",
  "error",
  ...LOG_FIELDS,
]);
const MSG_SET: ReadonlySet<string> = new Set(LOG_MSGS);

/** A word of 1–12 unicode characters with no whitespace. */
const word = fc
  .string({ unit: "grapheme", minLength: 1, maxLength: 12 })
  .map((w) => w.replace(/\s/g, "x"));

/** Writer-like text: at least two words joined by spaces, so it can never match SAFE_VALUE. */
const secretSentence = fc
  .array(fc.oneof(word, fc.constantFrom("मेरा", "naïve", "😀", "<b>", '"q"')), {
    minLength: 2,
    maxLength: 8,
  })
  .map((ws) => ws.join(" "));

/** Strings that do match SAFE_VALUE (ids, enums, routes), so the pass-through path runs. */
const safeString = fc.stringMatching(/^[A-Za-z0-9_.:@+\-/]{0,80}$/);

const identifierName = fc.stringMatching(/^[A-Za-z_$][A-Za-z0-9_$]{0,40}$/);
// Long names and codes, so `<type>:<code>` can exceed SAFE_VALUE's 80 characters.
const longIdentifierName = fc.stringMatching(/^[A-Za-z_][A-Za-z0-9_]{30,40}$/);
const longSafeString = fc.stringMatching(/^[A-Za-z0-9_.:@+\-/]{50,80}$/);

interface Generated {
  value: unknown;
  secrets: string[];
}

const errorValue: fc.Arbitrary<Generated> = fc
  .record({
    message: secretSentence,
    name: fc.oneof(
      identifierName,
      longIdentifierName,
      secretSentence,
      fc.constant("Error"),
    ),
    code: fc.option(
      fc.oneof(safeString, longSafeString, secretSentence, fc.integer()),
      {
        nil: undefined,
      },
    ),
  })
  .map(({ message, name, code }) => {
    const err = new Error(message) as Error & { code?: unknown };
    err.name = name;
    if (code !== undefined) err.code = code;
    const secrets = [message];
    if (/\s/.test(name)) secrets.push(name);
    if (typeof code === "string" && /\s/.test(code)) secrets.push(code);
    return { value: err, secrets };
  });

const leafValue: fc.Arbitrary<Generated> = fc.oneof(
  secretSentence.map((s) => ({ value: s, secrets: [s] })),
  safeString.map((s) => ({ value: s, secrets: [] })),
  fc.string({ unit: "grapheme" }).map((s) => ({ value: s, secrets: [] })),
  fc.double().map((n) => ({ value: n, secrets: [] })),
  fc
    .constantFrom(Number.NaN, Infinity, -Infinity, -0)
    .map((n) => ({ value: n, secrets: [] })),
  fc.integer().map((n) => ({ value: n, secrets: [] })),
  fc.boolean().map((b) => ({ value: b, secrets: [] })),
  fc.constantFrom(null, undefined).map((v) => ({ value: v, secrets: [] })),
  fc.bigInt().map((b) => ({ value: b, secrets: [] })),
  secretSentence.map((s) => ({ value: new String(s), secrets: [s] })),
  errorValue,
);

/** Leaves, and arrays or nested objects that hide secrets inside. */
const anyValue: fc.Arbitrary<Generated> = fc.letrec<{ v: Generated }>(
  (tie) => ({
    v: fc.oneof(
      { depthSize: "small", withCrossShrink: true },
      leafValue,
      fc.array(tie("v"), { maxLength: 4 }).map((items) => ({
        value: items.map((i) => i.value),
        secrets: items.flatMap((i) => i.secrets),
      })),
      fc
        .array(
          fc.tuple(fc.oneof(fc.constantFrom(...LOG_FIELDS), word), tie("v")),
          {
            maxLength: 4,
          },
        )
        .map((entries) => ({
          value: Object.fromEntries(entries.map(([k, i]) => [k, i.value])),
          secrets: entries.flatMap(([, i]) => i.secrets),
        })),
    ),
  }),
).v;

const anyKey = fc.oneof(
  fc.constantFrom(...LOG_FIELDS),
  fc.constantFrom(
    "__proto__",
    "constructor",
    "prototype",
    "toString",
    "valueOf",
    "hasOwnProperty",
    "error",
    "severity",
    "msg",
    "message",
    "text",
  ),
  fc.string({ unit: "grapheme", maxLength: 20 }),
  secretSentence,
);

type Shape = "plain" | "null-proto" | "json-parsed" | "inherited";

/**
 * A field object built one of four ways, so `__proto__` becomes a real own key
 * (defineProperty, JSON.parse) and allow-listed keys can sit on the prototype chain only.
 */
const fieldObject = fc
  .record({
    entries: fc.array(fc.tuple(anyKey, anyValue), { maxLength: 10 }),
    inherited: fc.array(
      fc.tuple(fc.constantFrom(...LOG_FIELDS), secretSentence),
      {
        maxLength: 4,
      },
    ),
    shape: fc.constantFrom<Shape>(
      "plain",
      "null-proto",
      "json-parsed",
      "inherited",
    ),
  })
  .map(({ entries, inherited, shape }) => {
    const secrets = entries.flatMap(([k, g]) => {
      const s = [...g.secrets];
      if (/\s/.test(k)) s.push(k);
      return s;
    });
    let target: Record<string, unknown>;
    if (shape === "null-proto") {
      target = Object.create(null) as Record<string, unknown>;
    } else if (shape === "inherited") {
      // Inherited allow-listed keys carry secrets; only own keys may be written.
      target = Object.create(Object.fromEntries(inherited)) as Record<
        string,
        unknown
      >;
      secrets.push(...inherited.map(([, s]) => s));
    } else {
      target = {};
    }
    for (const [k, g] of entries) {
      Object.defineProperty(target, k, {
        value: g.value,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    if (shape === "json-parsed") {
      // JSON.parse makes `__proto__` an own key; drop values JSON cannot carry.
      const json = JSON.stringify(target, (_k, v: unknown) =>
        typeof v === "bigint" ? v.toString() : v,
      );
      return { fields: JSON.parse(json) as unknown, secrets };
    }
    return { fields: target as unknown, secrets };
  });

const anyMsg = fc.oneof(
  fc
    .constantFrom(...LOG_MSGS)
    .map((m) => ({ msg: m as unknown, secrets: [] as string[] })),
  secretSentence.map((s) => ({ msg: s as unknown, secrets: [s] })),
  fc
    .string({ unit: "grapheme" })
    .map((s) => ({ msg: s as unknown, secrets: [] })),
);

function checkLine(line: string, secrets: readonly string[]): void {
  const parsed: unknown = JSON.parse(line);
  expect(
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed),
  ).toBe(true);
  const record = parsed as Record<string, unknown>;
  // Own keys from the parsed JSON, including a literal "__proto__" if one were written.
  for (const key of Object.keys(record)) {
    expect(ALLOWED_KEYS.has(key), `unexpected key ${JSON.stringify(key)}`).toBe(
      true,
    );
  }
  expect(line.includes('"__proto__"')).toBe(false);
  expect(["INFO", "ERROR"]).toContain(record.severity);
  expect(
    typeof record.msg === "string" &&
      (MSG_SET.has(record.msg) || record.msg === DROPPED),
  ).toBe(true);
  for (const [key, value] of Object.entries(record)) {
    if (key === "severity") continue;
    expect(["string", "number", "boolean"]).toContain(typeof value);
    if (typeof value === "string") {
      expect(
        SAFE_VALUE.test(value) || value === DROPPED,
        `value of ${key} is not safe: ${JSON.stringify(value)}`,
      ).toBe(true);
    }
    if (typeof value === "number") expect(Number.isFinite(value)).toBe(true);
  }
  for (const secret of secrets) {
    expect(
      line.includes(secret),
      `secret leaked: ${JSON.stringify(secret)}`,
    ).toBe(false);
    expect(line.includes(JSON.stringify(secret).slice(1, -1))).toBe(false);
  }
}

describe("Property 23: The logger drops everything outside the allow-list", () => {
  it("info and error write only allow-listed keys with safe values and no secret text", () => {
    fc.assert(
      fc.property(
        anyMsg,
        fieldObject,
        fc.option(fc.oneof(errorValue, leafValue), { nil: undefined }),
        (m, f, err) => {
          const lines: string[] = [];
          const log = createLogger((line) => lines.push(line));
          // The public types forbid these inputs; callers in plain JS or with `as` can still
          // pass them, so the runtime must hold the line.
          log.info(m.msg as LogMsg, f.fields as LogFields);
          log.error(m.msg as LogMsg, f.fields as LogFields, err?.value);
          expect(lines).toHaveLength(2);
          const secrets = [...m.secrets, ...f.secrets, ...(err?.secrets ?? [])];
          for (const line of lines) {
            expect(line.includes("\n")).toBe(false);
            checkLine(line, secrets);
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});
