// Feature: 01-foundation, Property 1: Safe redirect stays same-origin or falls back to /write
//
// For all strings `s`, `safeNext(s)` returns `s` when `s` is a single-slash same-origin path
// that is not an auth route, and `/write` for every other input (absolute URLs,
// protocol-relative `//host`, `/\host`, backslashes, schemes, control characters, encoded
// separators, very long values, auth routes in any case). The result is always a path that
// begins with a single `/` and never points to another origin.
//
// The expected decision is modelled here from the rules in design §3, not by calling
// `safeNext`. Two deliberate differences from a naive reading of the property:
// - encoded `/` or `\` (`%2F`, `%5C`, any case, also `%25`-double-encoded) always fall back,
//   because a later decode could turn them into `//host` or `/\host`;
// - an auth route is detected on the percent-decoded pathname, because the Next.js router
//   decodes the path before matching (`/%73ign-in` renders `/sign-in`).
//
// **Validates: Requirements 1.6, 1.7, 1.8**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { safeNext } from "./next-path.ts";

const WRITE = "/write";
const APP = "https://app.inkwise.io";

// ---- The model ------------------------------------------------------------------------

function decodeOnce(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    // A malformed escape is not decoded by the router either; it can't match a route.
    return pathname;
  }
}

/** Control characters (U+0000–U+0020, so space too), DEL and backslash. */
function hasControlSpaceOrBackslash(s: string): boolean {
  return [...s].some((c) => {
    const code = c.codePointAt(0) ?? 0;
    return code <= 0x20 || code === 0x7f || c === "\\";
  });
}

/** `/sign-in`, `/api/auth` and anything below them, in any case, after decoding. */
function isAuthPath(pathname: string): boolean {
  return /^\/(?:sign-in|api\/auth)(?:\/|$)/i.test(decodeOnce(pathname));
}

function expectedNext(s: string): string {
  if (s.length === 0 || s.length > 2048) return WRITE;
  if (s[0] !== "/" || s[1] === "/") return WRITE;
  if (hasControlSpaceOrBackslash(s)) return WRITE;
  if (/%(?:25)*(?:2f|5c)/i.test(s)) return WRITE;
  let url: URL;
  try {
    url = new URL(s, APP);
  } catch {
    return WRITE;
  }
  if (url.origin !== APP || url.pathname.startsWith("//")) return WRITE;
  if (isAuthPath(url.pathname)) return WRITE;
  return s;
}

/** The model-free safety invariant every result must satisfy. */
function assertSafe(input: string, result: string): void {
  expect([input, WRITE]).toContain(result);
  if (result === WRITE) return;
  expect(result.startsWith("/")).toBe(true);
  expect(result.startsWith("//")).toBe(false);
  // Browsers strip tab/CR/LF and treat "\" as "/" when resolving a Location header.
  expect(hasControlSpaceOrBackslash(result)).toBe(false);
  const url = new URL(result, APP);
  expect(url.origin).toBe(APP);
  expect(url.pathname.startsWith("//")).toBe(false);
  expect(isAuthPath(url.pathname)).toBe(false);
}

// ---- Generators -----------------------------------------------------------------------

const SEGMENT_CHARS = [
  ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~!$&'()*+,;=:@",
  "é",
  "ü",
  "म",
  "😀",
];

const segment = fc
  .array(fc.constantFrom(...SEGMENT_CHARS), { minLength: 1, maxLength: 12 })
  .map((cs) => cs.join(""))
  .filter((s) => !/^\.+$/.test(s)); // dot segments are normalised away by the parser

const queryOrHashText = fc
  .array(fc.constantFrom(...SEGMENT_CHARS, "/", "?"), { maxLength: 20 })
  .map((cs) => cs.join(""));

/** A same-origin app path: segments, an optional query and an optional hash. */
const appPath = fc
  .record({
    segments: fc.array(segment, { maxLength: 6 }),
    trailingSlash: fc.boolean(),
    query: fc.option(queryOrHashText, { nil: undefined }),
    hash: fc.option(queryOrHashText, { nil: undefined }),
  })
  .map(({ segments, trailingSlash, query, hash }) => {
    let path = `/${segments.join("/")}`;
    if (trailingSlash && segments.length > 0) path += "/";
    if (query !== undefined) path += `?${query}`;
    if (hash !== undefined) path += `#${hash}`;
    return path;
  })
  .filter((p) => !isAuthPath(new URL(p, APP).pathname));

/** Randomly upper-cases letters: `/SiGn-In`, `/API/auth`. */
const mixedCase = (s: string) =>
  fc
    .array(fc.boolean(), { minLength: s.length, maxLength: s.length })
    .map((flags) =>
      [...s].map((c, i) => (flags[i] ? c.toUpperCase() : c)).join(""),
    );

const authRoute = fc
  .tuple(
    fc.constantFrom("/sign-in", "/api/auth").chain(mixedCase),
    fc.constantFrom(
      "",
      "/",
      "/check-email",
      "/signin/google",
      "/callback/resend?token=x",
      "?next=/write",
      "#top",
    ),
  )
  .map(([route, tail]) => route + tail);

/** Hostile fragments: separators, schemes, encodings, lookalikes, control characters. */
const hostileToken = fc.constantFrom(
  "//",
  "/\\",
  "\\",
  "\\\\",
  "///",
  "/\t/",
  "/\n/",
  "/\r/",
  " ",
  "\u0000",
  "\u007f",
  "\u00a0",
  "\u2028",
  "\ufeff",
  "%2F",
  "%2f",
  "%5C",
  "%5c",
  "%252F",
  "%25252f",
  "%2e%2e",
  "%73ign-in",
  "%61pi/%61uth",
  "/./",
  "/../",
  "..",
  "https:",
  "http://evil.example",
  "https://evil.example/write",
  "javascript:alert(1)",
  "JaVaScRiPt:",
  "data:text/html,x",
  "evil.example",
  "@evil.example",
  "／", // fullwidth solidus
  "∕", // division slash
  "⁄", // fraction slash
  "＼", // fullwidth reverse solidus
  "。", // ideographic full stop
  "sign-in",
  "SIGN-IN",
  "api/auth",
  "Api/Auth",
  "?",
  "#",
  "?next=//evil.example",
  "write",
);

/** Hostile and benign fragments joined, with or without a leading "/". */
const composed = fc
  .tuple(
    fc.constantFrom("", "/", "//", "\\"),
    fc.array(fc.oneof(hostileToken, segment, fc.constant("/")), {
      minLength: 1,
      maxLength: 8,
    }),
  )
  .map(([lead, parts]) => lead + parts.join(""));

/** Lengths around the 2048 limit, valid apart from their length. */
const longPath = fc
  .integer({ min: 2030, max: 2070 })
  .map((n) => `/${"a".repeat(n - 1)}`);

const adversarial = fc.oneof(
  fc.string(),
  fc.string({ unit: "binary" }),
  fc.string({ unit: "grapheme" }),
  composed,
  authRoute,
  appPath,
  longPath,
  fc.tuple(appPath, hostileToken).map(([p, t]) => p + t),
  fc.tuple(hostileToken, appPath).map(([t, p]) => t + p),
);

// ---- Properties -----------------------------------------------------------------------

describe("Feature: 01-foundation, Property 1: Safe redirect stays same-origin or falls back to /write", () => {
  it("returns the input unchanged or /write, as the model decides, and never another origin", () => {
    fc.assert(
      fc.property(adversarial, (s) => {
        const result = safeNext(s);
        assertSafe(s, result);
        expect(result).toBe(expectedNext(s));
      }),
      { numRuns: 5000 },
    );
  });

  it("returns valid app paths (segments, query, hash) unchanged", () => {
    fc.assert(
      fc.property(appPath, (p) => {
        expect(safeNext(p)).toBe(p);
      }),
      { numRuns: 500 },
    );
  });

  it("falls back to /write for auth routes in any case", () => {
    fc.assert(
      fc.property(authRoute, (r) => {
        expect(safeNext(r)).toBe(WRITE);
      }),
      { numRuns: 300 },
    );
  });

  it("decides a repeated parameter by its first value", () => {
    fc.assert(
      fc.property(
        adversarial,
        fc.array(adversarial, { maxLength: 3 }),
        (first, rest) => {
          expect(safeNext([first, ...rest])).toBe(expectedNext(first));
        },
      ),
      { numRuns: 300 },
    );
  });
});
