// Feature: 01-foundation, Property 3: Delete-confirmation predicate matches only the exact email
//
// For all account emails `e` and typed strings `t`, `canDelete(e, t)` is true if and only if
// `t` trimmed and lower-cased equals `e` lower-cased.
//
// What the design intends at the Unicode edges (design Property 3, Requirement 4.3 "types the
// account's email address exactly"): the comparison is plain `String.prototype.toLowerCase`
// (locale-independent, full Unicode lower-casing) after `String.prototype.trim` on the typed
// value only. There is no Unicode normalisation and no case folding beyond lower-casing, so:
//   - 'İ' (U+0130) lower-cases to "i̇" (i + U+0307): typing "i̇" matches, typing "i" does not.
//   - 'ß' stays 'ß': typing "SS" or "ss" for 'ß' does not match; 'ẞ' (U+1E9E) does.
//   - 'ı' (dotless i) is its own letter: it never matches 'i' or 'I'.
//   - Precomposed "é" and decomposed "e\u0301" are different addresses.
//   - Lookalikes (Cyrillic 'а', full-width '＠') and invisible characters that `trim` keeps
//     (U+200B zero-width space) never match.
/**
 * **Validates: Requirements 4.3**
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { canDelete } from "./confirm.ts";

const RUNS = { numRuns: 300 };

/** Every code point `String.prototype.trim` removes (ECMAScript WhiteSpace + LineTerminator). */
const TRIMMED_WS = [
  " ", "\t", "\n", "\r", "\v", "\f", "\u00a0", "\u1680", "\u2000", "\u2005", "\u200a",
  "\u2028", "\u2029", "\u202f", "\u205f", "\u3000", "\ufeff",
];
/** Whitespace-like characters that `trim` keeps: still wrong when typed around the email. */
const KEPT_INVISIBLE = ["\u200b", "\u200c", "\u200d", "\u2060"];

/**
 * Letters for generated Unicode addresses. Lower-casing each of these is context-free, so a
 * per-code-point edit changes the lower-cased string exactly where it was made. Greek sigma,
 * whose lower case depends on its neighbours, is covered by the oracle property below.
 */
const UNICODE_LETTERS = [
  ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
  "é", "É", "ü", "Ü", "ñ", "Ñ", "ß", "ẞ", "İ", "ı", "ø", "Ø", "Ω", "ω", "Ж", "ж",
  "अ", "क", "ि", "日", "本", "😀", "ǅ", "ﬁ",
];
const letter = fc.constantFrom(...UNICODE_LETTERS);
const word = (max: number) =>
  fc.array(letter, { minLength: 1, maxLength: max }).map((cs) => cs.join(""));

const unicodeEmail = fc
  .tuple(
    fc.array(word(8), { minLength: 1, maxLength: 3 }),
    fc.array(word(8), { minLength: 1, maxLength: 3 }),
    fc.constantFrom("com", "in", "org", "भारत", "io"),
  )
  .map(([local, labels, tld]) => `${local.join(".")}@${[...labels, tld].join(".")}`);

/** Valid addresses (fast-check's RFC 5322 generator) plus Unicode ones. */
const email = fc.oneof(fc.emailAddress(), unicodeEmail);

const points = (s: string) => Array.from(s);

/** Upper-cases a code point only when lower-casing brings it back (not 'ß', 'ı', 'ﬁ', 'ǅ'...). */
const caseFlippable = (c: string) => c.toUpperCase().toLowerCase() === c.toLowerCase();

/** A per-code-point mix of upper, lower and unchanged case. */
const caseVariant = (s: string) =>
  fc
    .array(fc.constantFrom("upper", "lower", "keep"), {
      minLength: points(s).length,
      maxLength: points(s).length,
    })
    .map((choices) =>
      points(s)
        .map((c, i) => {
          const choice = choices[i];
          if (choice === "lower") return c.toLowerCase();
          if (choice === "upper" && caseFlippable(c)) return c.toUpperCase();
          return c;
        })
        .join(""),
    );

const wsRun = fc
  .array(fc.constantFrom(...TRIMMED_WS), { maxLength: 4 })
  .map((ws) => ws.join(""));

/** Case variant wrapped in whitespace that `trim` removes. */
const acceptedVariant = (s: string) =>
  fc.tuple(wsRun, caseVariant(s), wsRun).map(([a, v, b]) => `${a}${v}${b}`);

const nonWsChar = fc.constantFrom(...UNICODE_LETTERS, ".", "@", "-", "_", "+");

/** One code point replaced by a character whose lower case differs. */
const oneChanged = (s: string) =>
  fc
    .tuple(fc.nat({ max: points(s).length - 1 }), nonWsChar)
    .filter(([i, r]) => r.toLowerCase() !== points(s)[i]!.toLowerCase())
    .map(([i, r]) => points(s).toSpliced(i, 1, r).join(""));

/** One code point dropped. */
const oneDropped = (s: string) =>
  fc.nat({ max: points(s).length - 1 }).map((i) => points(s).toSpliced(i, 1).join(""));

/** One non-whitespace code point added anywhere, including either end. */
const oneAdded = (s: string) =>
  fc
    .tuple(fc.nat({ max: points(s).length }), nonWsChar)
    .map(([i, r]) => points(s).toSpliced(i, 0, r).join(""));

/** A strict prefix, or the email with extra text before or after it. */
const prefixOrSuffix = (s: string) =>
  fc.oneof(
    fc.nat({ max: points(s).length - 1 }).map((n) => points(s).slice(0, n).join("")),
    fc.nat({ max: points(s).length - 1 }).map((n) => points(s).slice(n + 1).join("")),
    word(4).map((w) => `${s}${w}`),
    word(4).map((w) => `${w}${s}`),
    fc.constantFrom(".", ",", ">", ")").map((p) => `${s}${p}`),
    fc.constantFrom("<", "(", "mailto:").map((p) => `${p}${s}`),
  );

/** Whitespace (trimmable or not) inside the address, or invisible characters around it. */
const innerWhitespace = (s: string) =>
  fc.oneof(
    fc
      .tuple(
        fc.integer({ min: 1, max: Math.max(1, points(s).length - 1) }),
        fc.constantFrom(...TRIMMED_WS, ...KEPT_INVISIBLE),
      )
      .map(([i, w]) => points(s).toSpliced(i, 0, w).join("")),
    fc
      .tuple(fc.constantFrom(...KEPT_INVISIBLE), fc.boolean())
      .map(([w, front]) => (front ? `${w}${s}` : `${s}${w}`)),
  );

/** Visually confusable replacements: Cyrillic, full-width and dotless forms. */
const LOOKALIKES: Record<string, string[]> = {
  a: ["\u0430"], // Cyrillic а
  e: ["\u0435"], // Cyrillic е
  o: ["\u043e", "\u03bf"], // Cyrillic о, Greek ο
  p: ["\u0440"], // Cyrillic р
  c: ["\u0441"], // Cyrillic с
  i: ["\u0456", "\u0131"], // Cyrillic і, dotless ı
  "@": ["\uff20", "\ufe6b"], // full-width ＠, small ﹫
  ".": ["\uff0e", "\u2024"], // full-width ．, one-dot leader
  "-": ["\u2010", "\u2212"], // hyphen, minus sign
};
const lookalike = (s: string) => {
  const spots = points(s).flatMap((c, i) =>
    (LOOKALIKES[c.toLowerCase()] ?? []).map((r) => [i, r] as const),
  );
  // Every generated email contains '@', so there is always at least one spot.
  return fc.constantFrom(...spots).map(([i, r]) => points(s).toSpliced(i, 1, r).join(""));
};

/** Near misses, then disguised with case and whitespace that the predicate forgives. */
const rejectedVariant = (s: string) =>
  fc
    .oneof(
      oneChanged(s),
      oneDropped(s),
      oneAdded(s),
      prefixOrSuffix(s),
      innerWhitespace(s),
      lookalike(s),
    )
    .chain((miss) =>
      // Disguising only applies case changes that survive lower-casing, plus trimmed
      // whitespace, so it never turns a miss back into a match.
      fc.oneof(fc.constant(miss), acceptedVariant(miss)),
    );

const expected = (e: string, t: string) => t.trim().toLowerCase() === e.toLowerCase();

describe("Property 3: Delete-confirmation predicate matches only the exact email", () => {
  it("accepts the email itself, any case variant and surrounding whitespace", () => {
    fc.assert(
      fc.property(
        email.chain((e) => fc.tuple(fc.constant(e), acceptedVariant(e))),
        ([e, typed]) => {
          expect(canDelete(e, e)).toBe(true);
          expect(canDelete(e, typed)).toBe(true);
        },
      ),
      RUNS,
    );
  });

  it("rejects near misses, prefixes, suffixes, inner whitespace and lookalikes", () => {
    fc.assert(
      fc.property(
        email.chain((e) => fc.tuple(fc.constant(e), rejectedVariant(e))),
        ([e, typed]) => {
          expect(canDelete(e, typed)).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it("is true exactly when the trimmed, lower-cased typed value equals the lower-cased email", () => {
    const anyEmail = fc.oneof(
      email,
      // Context-sensitive lower-casing (final sigma) and decomposed letters.
      fc
        .tuple(
          fc.constantFrom("ΑΣ", "ΟΔΥΣΣΕΥΣ", "σίσυφος", "Ως", "e\u0301", "é", "İstanbul"),
          fc.emailAddress(),
        )
        .map(([greek, a]) => `${greek}${a}`),
    );
    fc.assert(
      fc.property(
        anyEmail.chain((e) =>
          fc.tuple(
            fc.constant(e),
            fc.oneof(
              acceptedVariant(e),
              rejectedVariant(e),
              fc.constant(e.toUpperCase()),
              fc.string({ unit: "grapheme", maxLength: 30 }),
            ),
          ),
        ),
        ([e, typed]) => {
          expect(canDelete(e, typed)).toBe(expected(e, typed));
        },
      ),
      RUNS,
    );
  });

  it("states the intended Unicode edge cases", () => {
    // 'İ' lower-cases to "i̇" (two code points), so the dotted form matches and plain 'i' does not.
    expect(canDelete("İlker@example.com", "i\u0307lker@example.com")).toBe(true);
    expect(canDelete("İlker@example.com", "ilker@example.com")).toBe(false);
    expect(canDelete("i\u0307lker@example.com", "İLKER@EXAMPLE.COM")).toBe(true);
    // 'ß' has no single-letter upper case under toUpperCase; "SS" is a different address.
    expect(canDelete("straße@example.de", "STRASSE@EXAMPLE.DE")).toBe(false);
    expect(canDelete("straße@example.de", "STRAẞE@EXAMPLE.DE")).toBe(true);
    // Dotless 'ı' is its own letter.
    expect(canDelete("ilker@example.com", "ılker@example.com")).toBe(false);
    // Final sigma: lower-casing both sides the same way makes "ΑΣ" match "ας".
    expect(canDelete("ΑΣ@example.com", "ας@example.com")).toBe(true);
    expect(canDelete("ΑΣ@example.com", "ασ@example.com")).toBe(false);
    // No normalisation: precomposed and decomposed 'é' differ.
    expect(canDelete("josé@example.com", "jose\u0301@example.com")).toBe(false);
    // Lookalikes and kept invisibles.
    expect(canDelete("asha@example.com", "\u0430sha@example.com")).toBe(false);
    expect(canDelete("asha@example.com", "asha\uff20example.com")).toBe(false);
    expect(canDelete("asha@example.com", "\u200basha@example.com")).toBe(false);
    // Without an account email the predicate is true for blank input, which is why the
    // delete form never shows the button when the account has no email.
    expect(canDelete("", "   ")).toBe(true);
  });
});
