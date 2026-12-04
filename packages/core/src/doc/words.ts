import type { DocJson } from "./schema.ts";

const segmenter = new Intl.Segmenter("en", { granularity: "word" });

function collect(node: DocJson, out: string[]): void {
  if (node.type === "text") {
    out.push(node.text ?? "");
    return;
  }
  if (node.type === "hardBreak") {
    out.push("\n");
    return;
  }
  // Every non-inline node is a block: its edges separate words.
  out.push("\n");
  for (const child of node.content ?? []) collect(child, out);
  out.push("\n");
}

/**
 * Counts Unicode word segments (`Intl.Segmenter`, `isWordLike`) in a Doc_Schema document.
 * Block boundaries and hard breaks separate words; text runs inside one block are joined,
 * so a mark that starts mid-word doesn't split the word.
 */
export function wordCount(doc: DocJson): number {
  const out: string[] = [];
  collect(doc, out);
  let n = 0;
  for (const s of segmenter.segment(out.join(""))) if (s.isWordLike) n++;
  return n;
}
