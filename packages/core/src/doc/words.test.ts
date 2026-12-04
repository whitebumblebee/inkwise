import { describe, expect, it } from "vitest";
import { type DocJson, wordCount } from "./index.ts";

const text = (t: string): DocJson => ({ type: "text", text: t });
const para = (...t: string[]): DocJson => ({
  type: "paragraph",
  content: t.map(text),
});
const doc = (...content: DocJson[]): DocJson => ({ type: "doc", content });

describe("wordCount", () => {
  it("counts English words", () => {
    expect(
      wordCount(doc(para("The quick brown fox jumps over the lazy dog"))),
    ).toBe(9);
  });

  it("does not count punctuation, and keeps contractions and numbers as one word", () => {
    expect(
      wordCount(doc(para("Wait — what?! It's 3.5 km, isn't it… (yes)."))),
    ).toBe(8);
    expect(wordCount(doc(para("... !!! — ,,, ???")))).toBe(0);
  });

  it("counts Devanagari words and Hindi-English mixes", () => {
    expect(wordCount(doc(para("मेरा नाम राहुल है")))).toBe(4);
    expect(wordCount(doc(para("आज का meeting बहुत productive था।")))).toBe(6);
  });

  it("treats block boundaries and hard breaks as separators", () => {
    expect(wordCount(doc(para("end"), para("start")))).toBe(2);
    expect(
      wordCount(
        doc({
          type: "paragraph",
          content: [text("one"), { type: "hardBreak" }, text("two")],
        }),
      ),
    ).toBe(2);
    expect(
      wordCount(
        doc({
          type: "bulletList",
          content: [
            { type: "listItem", content: [para("alpha")] },
            { type: "listItem", content: [para("beta")] },
          ],
        }),
      ),
    ).toBe(2);
  });

  it("joins text runs inside one paragraph, so a mark mid-word does not split it", () => {
    expect(
      wordCount(
        doc({
          type: "paragraph",
          content: [
            text("un"),
            { type: "text", text: "believable", marks: [{ type: "bold" }] },
          ],
        }),
      ),
    ).toBe(1);
  });

  it("returns 0 for an empty document", () => {
    expect(wordCount(doc({ type: "paragraph" }))).toBe(0);
    expect(wordCount(doc(para("   ")))).toBe(0);
  });
});
