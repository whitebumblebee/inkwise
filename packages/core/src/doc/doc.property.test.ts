// Feature: 01-foundation, Property 18: The document schema round-trips through Yjs
//
// For all documents valid under the Doc_Schema, converting to a Yjs document and back gives
// an equal document with the same word count; our converter writes the same Y.XmlFragment
// that y-prosemirror (what TipTap Collaboration reads) writes for the same document; and
// JSON with an unknown node or mark, or a link href whose scheme is not http, https or
// mailto, is rejected with the offending name.
//
// **Validates: Requirements 12.3, 12.4, 12.5, 12.6**
//
// y-prosemirror is a dev-only dependency used only here, as the reference implementation.
import fc from "fast-check";
import { Node } from "prosemirror-model";
import { describe, expect, it } from "vitest";
import {
  prosemirrorJSONToYDoc,
  yXmlFragmentToProseMirrorRootNode,
} from "y-prosemirror";
import * as Y from "yjs";
import {
  docSchema,
  docToYDoc,
  HEADING_LEVELS,
  INKWISE_ORIGINS,
  validateDocJson,
  wordCount,
  yDocToDoc,
  type DocJson,
} from "./index.ts";

const RUNS = { numRuns: 200 };
const FIELD = "default";

// ---------- generators of valid documents ----------

const words = fc.constantFrom(
  "The ",
  "quick",
  " brown fox",
  "isn't",
  " 3.5 km, ",
  "— wait?! ",
  "मेरा नाम ",
  "राहुल है।",
  "meeting ",
  "😀 emoji ",
  "   ",
  "\u00a0",
  "e\u0301",
);
const textValue = fc.oneof(
  words,
  fc.string({ unit: "grapheme", minLength: 1, maxLength: 12 }),
);

const href = fc.oneof(
  fc.webUrl({ withQueryParameters: true, withFragments: true }),
  // A local part starting with "/" makes "mailto://..." which has an authority and doesn't
  // parse as a URL; the schema rejects it, so it isn't a valid document.
  fc
    .emailAddress()
    .filter((e) => !e.startsWith("/"))
    .map((e) => `mailto:${e}`),
);

const markSet = fc.record(
  {
    bold: fc.constant(true),
    italic: fc.constant(true),
    link: href,
    inkwiseOrigin: fc.constantFrom(...INKWISE_ORIGINS),
  },
  { requiredKeys: [] },
);

const textNode = fc.tuple(textValue, markSet).map(([text, m]): DocJson => {
  const marks: NonNullable<DocJson["marks"]> = [];
  // Deliberately not in schema order: Node.toJSON() sorts them (see canonical()).
  if (m.inkwiseOrigin)
    marks.push({ type: "inkwiseOrigin", attrs: { origin: m.inkwiseOrigin } });
  if (m.link) marks.push({ type: "link", attrs: { href: m.link } });
  if (m.italic) marks.push({ type: "italic" });
  if (m.bold) marks.push({ type: "bold" });
  return marks.length ? { type: "text", text, marks } : { type: "text", text };
});
const inline = fc.oneof(
  { arbitrary: textNode, weight: 6 },
  { arbitrary: fc.constant<DocJson>({ type: "hardBreak" }), weight: 1 },
);
const inlineContent = fc.array(inline, { maxLength: 6 });
const withContent = (
  type: string,
  content: DocJson[],
  attrs?: Record<string, unknown>,
): DocJson => ({
  type,
  ...(attrs ? { attrs } : {}),
  ...(content.length ? { content } : {}),
});

const { block } = fc.letrec<{ block: DocJson; listItem: DocJson }>((tie) => ({
  // maxDepth: past it, oneof takes the first (non-recursive) arbitrary.
  block: fc.oneof(
    { maxDepth: 4, depthIdentifier: "doc" },
    inlineContent.map((c) => withContent("paragraph", c)),
    fc
      .tuple(fc.constantFrom(...HEADING_LEVELS), inlineContent)
      .map(([level, c]) => withContent("heading", c, { level })),
    fc
      .array(tie("block"), { minLength: 1, maxLength: 3 })
      .map((c) => withContent("blockquote", c)),
    fc
      .array(tie("listItem"), { minLength: 1, maxLength: 3 })
      .map((c) => withContent("bulletList", c)),
    fc
      .tuple(
        fc.integer({ min: -5, max: 1000 }),
        fc.array(tie("listItem"), { minLength: 1, maxLength: 3 }),
      )
      .map(([start, c]) => withContent("orderedList", c, { start })),
  ),
  listItem: fc
    .tuple(inlineContent, fc.array(tie("block"), { maxLength: 2 }))
    .map(([first, rest]) =>
      withContent("listItem", [withContent("paragraph", first), ...rest]),
    ),
}));

/** Canonical ProseMirror JSON: default attrs filled, adjacent equal-mark text merged, marks in schema order. */
const canonical = (json: DocJson): DocJson =>
  Node.fromJSON(docSchema, json).toJSON() as DocJson;

const validDoc = fc.oneof(
  {
    arbitrary: fc.constant<DocJson>({
      type: "doc",
      content: [{ type: "paragraph" }],
    }),
    weight: 1,
  },
  {
    arbitrary: fc
      .array(block, { minLength: 1, maxLength: 5 })
      .map((content) => canonical({ type: "doc", content })),
    weight: 9,
  },
);

// ---------- structural view of a Y.XmlFragment (update bytes differ: random clientIDs) ----------

type YView =
  | { text: unknown[] }
  | { element: string; attrs: Record<string, unknown>; children: YView[] };
const viewChildren = (parent: Y.XmlFragment | Y.XmlElement): YView[] =>
  parent.toArray().map((child) => {
    if (child instanceof Y.XmlText)
      return { text: child.toDelta() as unknown[] };
    if (child instanceof Y.XmlElement) {
      return {
        element: child.nodeName,
        attrs: child.getAttributes(),
        children: viewChildren(child),
      };
    }
    throw new Error(`unexpected Yjs child ${String(child)}`);
  });

// ---------- invalid-document helpers ----------

const clone = (json: DocJson): DocJson => structuredClone(json);
/** Every content array in the tree that can take another node, plus the doc's own. */
function contentArrays(node: DocJson, out: DocJson[][] = []): DocJson[][] {
  if (node.type === "text" || node.type === "hardBreak") return out;
  node.content ??= [];
  out.push(node.content);
  for (const child of node.content) contentArrays(child, out);
  return out;
}
/** Every text node in the tree; adds one (in a new paragraph) when there is none. */
function textNodes(doc: DocJson): DocJson[] {
  const found: DocJson[] = [];
  const walk = (n: DocJson) => {
    if (n.type === "text") found.push(n);
    n.content?.forEach(walk);
  };
  walk(doc);
  if (found.length === 0) {
    const t: DocJson = { type: "text", text: "x" };
    doc.content!.push({ type: "paragraph", content: [t] });
    found.push(t);
  }
  return found;
}

const knownNodes = new Set(Object.keys(docSchema.nodes));
const knownMarks = new Set(Object.keys(docSchema.marks));
const unknownName = (known: Set<string>) =>
  fc
    .oneof(
      fc.constantFrom(
        "codeBlock",
        "image",
        "table",
        "strike",
        "underline",
        "code",
        "Paragraph",
        "bold ",
        "constructor",
        "toString",
        "hasOwnProperty",
        "__proto__",
      ),
      fc.string({ minLength: 1, maxLength: 12 }),
    )
    .filter((n) => !known.has(n));

const badHref = fc.oneof(
  fc.constantFrom(
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "  javascript:alert(1)",
    "java\tscript:alert(1)",
    "data:text/html,<b>x</b>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "ftp://example.com",
    "/relative/path",
    "example.com",
    "//example.com",
    "",
  ),
  fc
    .tuple(
      fc.stringMatching(/^[a-z][a-z0-9+.-]{0,10}$/),
      fc.string({ maxLength: 10 }),
    )
    .filter(([scheme]) => !["http", "https", "mailto"].includes(scheme))
    .map(([scheme, rest]) => `${scheme}:${rest}`),
);

describe("Property 18: The document schema round-trips through Yjs", () => {
  it("generated documents are valid under the Doc_Schema", () => {
    fc.assert(
      fc.property(validDoc, (json) => {
        expect(validateDocJson(json)).toMatchObject({ ok: true });
      }),
      RUNS,
    );
  });

  it("round-trips every valid document through Yjs, also via an encoded update (12.3)", () => {
    fc.assert(
      fc.property(validDoc, (json) => {
        const ydoc = docToYDoc(json, FIELD);
        expect(yDocToDoc(ydoc, FIELD)).toEqual(json);
        const fresh = new Y.Doc();
        Y.applyUpdate(fresh, Y.encodeStateAsUpdate(ydoc));
        expect(yDocToDoc(fresh, FIELD)).toEqual(json);
      }),
      RUNS,
    );
  });

  it("keeps the word count across the round trip (12.4)", () => {
    fc.assert(
      fc.property(validDoc, (json) => {
        expect(wordCount(yDocToDoc(docToYDoc(json, FIELD), FIELD))).toBe(
          wordCount(json),
        );
      }),
      RUNS,
    );
  });

  it("writes the same Y.XmlFragment as y-prosemirror, and each side reads the other's (TipTap compatibility)", () => {
    fc.assert(
      fc.property(validDoc, (json) => {
        const ours = docToYDoc(json, FIELD);
        const theirs = prosemirrorJSONToYDoc(docSchema, json, FIELD);
        expect(viewChildren(ours.getXmlFragment(FIELD))).toEqual(
          viewChildren(theirs.getXmlFragment(FIELD)),
        );
        expect(
          yXmlFragmentToProseMirrorRootNode(
            ours.getXmlFragment(FIELD),
            docSchema,
          ).toJSON(),
        ).toEqual(json);
        expect(yDocToDoc(theirs, FIELD)).toEqual(json);
      }),
      RUNS,
    );
  });

  it("rejects an unknown node anywhere in the tree, by name (12.5)", () => {
    fc.assert(
      fc.property(
        validDoc,
        unknownName(knownNodes),
        fc.nat(),
        fc.nat(),
        (json, name, where, at) => {
          const bad = clone(json);
          const arrays = contentArrays(bad);
          const target = arrays[where % arrays.length]!;
          target.splice(at % (target.length + 1), 0, { type: name });
          const error = `unknown node "${name}"`;
          expect(validateDocJson(bad)).toEqual({ ok: false, error });
          expect(() => docToYDoc(bad, FIELD)).toThrow(error);
        },
      ),
      RUNS,
    );
  });

  it("rejects an unknown mark on any text node, by name (12.5)", () => {
    fc.assert(
      fc.property(
        validDoc,
        unknownName(knownMarks),
        fc.nat(),
        fc.nat(),
        (json, name, where, at) => {
          const bad = clone(json);
          const texts = textNodes(bad);
          const t = texts[where % texts.length]!;
          t.marks ??= [];
          t.marks.splice(at % (t.marks.length + 1), 0, { type: name });
          const error = `unknown mark "${name}"`;
          expect(validateDocJson(bad)).toEqual({ ok: false, error });
          expect(() => docToYDoc(bad, FIELD)).toThrow(error);
        },
      ),
      RUNS,
    );
  });

  it("rejects a link whose href scheme is not http, https or mailto (12.6)", () => {
    fc.assert(
      fc.property(validDoc, badHref, fc.nat(), (json, hrefValue, where) => {
        const bad = clone(json);
        const texts = textNodes(bad);
        const t = texts[where % texts.length]!;
        t.marks = [
          ...(t.marks ?? []).filter((m) => m.type !== "link"),
          { type: "link", attrs: { href: hrefValue } },
        ];
        const error = "link href scheme not allowed";
        expect(validateDocJson(bad)).toEqual({ ok: false, error });
        expect(() => docToYDoc(bad, FIELD)).toThrow(error);
      }),
      RUNS,
    );
  });
});
