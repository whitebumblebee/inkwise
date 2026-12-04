import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createItemScanner } from "./stream-json.ts";

/**
 * Feature: 01-foundation, Property 19: Streaming JSON parsing equals whole-buffer parsing
 *
 * **Validates: Requirements 13.2**
 *
 * A document `{ ...before, <itemsKey>: [items], ...after }` is serialised by our own
 * serialiser (random whitespace between tokens, random escape forms per code unit), so we
 * know the exact span of every item. The whole text is then fed to the scanner in
 * arbitrary chunks.
 */

// ---------- value model ----------

type V = null | boolean | number | string | V[] | { entries: [string, V][] };

/** One UTF-16 code unit or code point: ASCII, specials, BMP, astral, lone surrogates. */
const unitArb = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.string({
      unit: "grapheme-ascii",
      minLength: 1,
      maxLength: 1,
    }),
  },
  {
    weight: 2,
    arbitrary: fc.constantFrom(
      '"',
      "\\",
      "/",
      "{",
      "}",
      "[",
      "]",
      ",",
      ":",
      "\n",
      "\t",
      "\u0000",
      "\u001f",
      "\u2028",
    ),
  },
  {
    weight: 1,
    arbitrary: fc.string({ unit: "binary", minLength: 1, maxLength: 1 }),
  },
  { weight: 1, arbitrary: fc.constantFrom("😀", "𝄞", "🇮🇳", "é", "हि") },
  {
    weight: 1,
    arbitrary: fc
      .integer({ min: 0xd800, max: 0xdfff })
      .map((u) => String.fromCharCode(u)), // lone surrogate
  },
);

const stringArb = (itemsKey: string): fc.Arbitrary<string> =>
  fc.oneof(
    {
      weight: 6,
      arbitrary: fc.array(unitArb, { maxLength: 12 }).map((a) => a.join("")),
    },
    {
      weight: 1,
      arbitrary: fc.constantFrom(
        itemsKey,
        `"${itemsKey}":[`,
        '{"items":[1,2]}',
        "]}",
        "\\",
      ),
    },
  );

const numberArb: fc.Arbitrary<number> = fc.oneof(
  fc.integer({ min: -1_000_000, max: 1_000_000 }),
  fc.double({ noNaN: true, noDefaultInfinity: true }),
);

const valueArb = (itemsKey: string): fc.Arbitrary<V> =>
  fc.letrec<{ value: V }>((tie) => ({
    value: fc.oneof(
      { depthSize: "small", maxDepth: 6 },
      fc.constant(null),
      fc.boolean(),
      numberArb,
      stringArb(itemsKey),
      fc.array(tie("value"), { maxLength: 4 }),
      fc
        .array(
          fc.tuple(
            fc.oneof(stringArb(itemsKey), fc.constant(itemsKey)),
            tie("value"),
          ),
          { maxLength: 4 },
        )
        .map((entries) => ({ entries })),
    ),
  })).value;

interface Doc {
  itemsKey: string;
  before: [string, V][];
  items: V[];
  after: [string, V][];
  seed: number;
}

const itemsKeyArb = fc.oneof(
  { weight: 3, arbitrary: fc.constant("items") },
  {
    weight: 1,
    arbitrary: fc
      .array(unitArb, { minLength: 0, maxLength: 6 })
      .map((a) => a.join("")),
  },
);

const docArb: fc.Arbitrary<Doc> = itemsKeyArb.chain((itemsKey) => {
  const otherEntry = fc.tuple(
    stringArb(itemsKey).filter((k) => k !== itemsKey), // no duplicate top-level key
    valueArb(itemsKey),
  );
  return fc.record({
    itemsKey: fc.constant(itemsKey),
    before: fc.array(otherEntry, { maxLength: 3 }),
    items: fc.array(valueArb(itemsKey), { maxLength: 8 }),
    after: fc.array(otherEntry, { maxLength: 3 }),
    seed: fc.integer(),
  });
});

// ---------- serialiser with known item spans ----------

/** Small deterministic PRNG so whitespace and escape choices follow the seed. */
function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Span {
  start: number;
  end: number;
  primitive: boolean;
}

interface Serialised {
  text: string;
  spans: Span[];
  /** Index of the closing `}` of the top-level object. */
  closeIndex: number;
}

function serialise(doc: Doc): Serialised {
  const rnd = prng(doc.seed);
  let out = "";
  const ws = (): void => {
    const n = rnd() < 0.5 ? 0 : Math.floor(rnd() * 4);
    for (let i = 0; i < n; i++) out += " \n\r\t"[Math.floor(rnd() * 4)];
  };
  const short: Record<string, string> = {
    '"': '\\"',
    "\\": "\\\\",
    "/": "\\/",
    "\b": "\\b",
    "\f": "\\f",
    "\n": "\\n",
    "\r": "\\r",
    "\t": "\\t",
  };
  const str = (s: string): void => {
    out += '"';
    for (let i = 0; i < s.length; i++) {
      const c = s[i] as string;
      const code = c.charCodeAt(0);
      const mustEscape = c === '"' || c === "\\" || code < 0x20;
      const r = rnd();
      if (short[c] !== undefined && (mustEscape || r < 0.3)) out += short[c];
      else if (mustEscape || r < 0.2) {
        const hex = code.toString(16).padStart(4, "0");
        out += `\\u${rnd() < 0.5 ? hex : hex.toUpperCase()}`;
      } else out += c;
    }
    out += '"';
  };
  const num = (n: number): void => {
    let t = JSON.stringify(n);
    if (Number.isInteger(n) && !t.includes("e") && rnd() < 0.2)
      t += rnd() < 0.5 ? "e0" : "E+0";
    out += t;
  };
  const value = (v: V): void => {
    if (v === null) out += "null";
    else if (typeof v === "boolean") out += v ? "true" : "false";
    else if (typeof v === "number") num(v);
    else if (typeof v === "string") str(v);
    else if (Array.isArray(v)) {
      out += "[";
      ws();
      v.forEach((x, i) => {
        if (i > 0) {
          out += ",";
          ws();
        }
        value(x);
        ws();
      });
      out += "]";
    } else entries(v.entries);
  };
  const entry = (k: string, write: () => void): void => {
    str(k);
    ws();
    out += ":";
    ws();
    write();
    ws();
  };
  const entries = (es: [string, V][], middle?: () => void): void => {
    out += "{";
    ws();
    const writers: [string, () => void][] = es.map(([k, v]) => [
      k,
      () => value(v),
    ]);
    if (middle) writers.splice(doc.before.length, 0, [doc.itemsKey, middle]);
    writers.forEach(([k, w], i) => {
      if (i > 0) {
        out += ",";
        ws();
      }
      entry(k, w);
    });
    out += "}";
  };

  const spans: Span[] = [];
  ws();
  entries([...doc.before, ...doc.after], () => {
    out += "[";
    ws();
    doc.items.forEach((x, i) => {
      if (i > 0) {
        out += ",";
        ws();
      }
      const start = out.length;
      value(x);
      spans.push({
        start,
        end: out.length,
        primitive:
          x === null || typeof x === "boolean" || typeof x === "number",
      });
      ws();
    });
    out += "]";
  });
  const closeIndex = out.length - 1;
  ws();
  return { text: out, spans, closeIndex };
}

// ---------- chunking ----------

function chunk(text: string, cuts: number[]): string[] {
  const points = [
    ...new Set(
      cuts.map((c) => (text.length === 0 ? 0 : c % (text.length + 1))),
    ),
  ].sort((a, b) => a - b);
  const parts: string[] = [];
  let prev = 0;
  for (const p of [...points, text.length]) {
    parts.push(text.slice(prev, p)); // empty chunks are allowed and must be harmless
    prev = p;
  }
  return parts;
}

const cutsArb = fc.oneof(
  { weight: 4, arbitrary: fc.array(fc.nat(), { maxLength: 40 }) },
  { weight: 1, arbitrary: fc.constant<number[] | "every">("every") },
);

const toChunks = (text: string, cuts: number[] | "every"): string[] =>
  cuts === "every"
    ? Array.from({ length: text.length }, (_, i) => text[i] as string)
    : chunk(text, cuts);

function scan(itemsKey: string, chunks: string[]) {
  const scanner = createItemScanner(itemsKey);
  const emitted: string[] = [];
  for (const c of chunks) emitted.push(...scanner.push(c));
  return { emitted, result: scanner.finish() };
}

// ---------- properties ----------

const TAG =
  "Feature: 01-foundation, Property 19: Streaming JSON parsing equals whole-buffer parsing";

describe(TAG, () => {
  it("chunked scanning yields exactly the items of a whole-buffer JSON.parse, in order, once each", () => {
    fc.assert(
      fc.property(docArb, cutsArb, (doc, cuts) => {
        const { text, spans } = serialise(doc);
        const whole = JSON.parse(text) as Record<string, unknown>;
        const { emitted, result } = scan(doc.itemsKey, toChunks(text, cuts));

        expect(emitted.map((e) => JSON.parse(e) as unknown)).toEqual(
          whole[doc.itemsKey],
        );
        // Each item exactly once, in order, as its exact source text.
        expect(emitted).toEqual(spans.map((s) => text.slice(s.start, s.end)));
        expect(result.status).toBe("complete");
        expect(result.buffer).toBe(text);
        expect(result.itemsFound).toBe(true);
        expect(result.itemsClosed).toBe(true);
        expect(result.itemCount).toBe(doc.items.length);
        expect(result.partialItem).toBeNull();
      }),
      { numRuns: 300 },
    );
  });

  it("a strict prefix yields only the items fully contained in it and finishes truncated", () => {
    fc.assert(
      fc.property(docArb, cutsArb, fc.nat(), (doc, cuts, k0) => {
        const { text, spans, closeIndex } = serialise(doc);
        const k = k0 % (closeIndex + 1); // stops before the closing brace
        const prefix = text.slice(0, k);
        const { emitted, result } = scan(doc.itemsKey, toChunks(prefix, cuts));

        // A string/array/object item is complete at its last char; a primitive only once
        // the delimiter after it (index `end`) has arrived.
        const expected = spans
          .filter((s) => (s.primitive ? s.end < k : s.end <= k))
          .map((s) => text.slice(s.start, s.end));
        expect(emitted).toEqual(expected);
        expect(result.status).toBe("truncated");
        expect(result.buffer).toBe(prefix);
        expect(result.itemCount).toBe(expected.length);
      }),
      { numRuns: 300 },
    );
  });
});
