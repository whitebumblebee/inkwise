import { describe, expect, it } from "vitest";
import { docSchema, validateDocJson } from "./index.ts";

const text = (t: string, marks?: unknown[]) =>
  marks ? { type: "text", text: t, marks } : { type: "text", text: t };
const para = (...content: unknown[]) => ({ type: "paragraph", content });
const doc = (...content: unknown[]) => ({ type: "doc", content });

const fullDoc = doc(
  { type: "heading", attrs: { level: 1 }, content: [text("Title")] },
  { type: "heading", attrs: { level: 3 }, content: [text("Sub")] },
  para(
    text("Plain "),
    text("bold", [{ type: "bold" }]),
    text(" and "),
    text("italic", [{ type: "italic" }]),
    { type: "hardBreak" },
    text("site", [
      { type: "link", attrs: { href: "https://example.com/a?b=c" } },
    ]),
    text(" mail", [{ type: "link", attrs: { href: "mailto:a@example.com" } }]),
    text(" old", [{ type: "link", attrs: { href: "http://example.com" } }]),
  ),
  {
    type: "blockquote",
    content: [
      para(
        text("Quoted", [
          { type: "inkwiseOrigin", attrs: { origin: "show_me" } },
        ]),
      ),
    ],
  },
  {
    type: "bulletList",
    content: [
      {
        type: "listItem",
        content: [
          para(text("one")),
          {
            type: "orderedList",
            attrs: { start: 3 },
            content: [
              {
                type: "listItem",
                content: [
                  para(
                    text("nested", [
                      {
                        type: "inkwiseOrigin",
                        attrs: { origin: "write_for_me" },
                      },
                    ]),
                  ),
                ],
              },
            ],
          },
        ],
      },
    ],
  },
);

describe("docSchema", () => {
  it("has exactly the nodes and marks of Requirement 12.1, with TipTap names", () => {
    expect(Object.keys(docSchema.nodes).sort()).toEqual(
      [
        "blockquote",
        "bulletList",
        "doc",
        "hardBreak",
        "heading",
        "listItem",
        "orderedList",
        "paragraph",
        "text",
      ].sort(),
    );
    expect(Object.keys(docSchema.marks).sort()).toEqual(
      ["bold", "inkwiseOrigin", "italic", "link"].sort(),
    );
  });
});

describe("validateDocJson", () => {
  it("accepts a document using every node and mark", () => {
    const r = validateDocJson(fullDoc);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.doc.toJSON()).toEqual(fullDoc);
  });

  it("accepts an empty document and an empty paragraph", () => {
    expect(validateDocJson(doc(para())).ok).toBe(true);
    expect(
      validateDocJson({ type: "doc", content: [{ type: "paragraph" }] }).ok,
    ).toBe(true);
  });

  it("rejects an unknown node by name", () => {
    const r = validateDocJson(
      doc(para(text("a")), { type: "codeBlock", content: [text("x")] }),
    );
    expect(r).toEqual({ ok: false, error: 'unknown node "codeBlock"' });
  });

  it("rejects an unknown nested node by name", () => {
    const r = validateDocJson(
      doc(para(text("a"), { type: "image", attrs: { src: "x" } })),
    );
    expect(r).toEqual({ ok: false, error: 'unknown node "image"' });
  });

  it("rejects an unknown mark by name", () => {
    const r = validateDocJson(doc(para(text("a", [{ type: "strike" }]))));
    expect(r).toEqual({ ok: false, error: 'unknown mark "strike"' });
  });

  it.each([
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    " javascript:alert(1)",
    "data:text/html,<b>x</b>",
    "vbscript:msgbox(1)",
    "ftp://example.com",
    "/relative/path",
    "",
  ])("rejects a link href %j", (href) => {
    const r = validateDocJson(
      doc(para(text("x", [{ type: "link", attrs: { href } }]))),
    );
    expect(r).toEqual({ ok: false, error: "link href scheme not allowed" });
  });

  it("rejects a link without an href", () => {
    const r = validateDocJson(doc(para(text("x", [{ type: "link" }]))));
    expect(r).toEqual({ ok: false, error: "link href scheme not allowed" });
  });

  it("rejects a heading level outside 1 to 3", () => {
    const r = validateDocJson(
      doc({ type: "heading", attrs: { level: 4 }, content: [text("x")] }),
    );
    expect(r.ok).toBe(false);
  });

  it("rejects an inkwiseOrigin that is not show_me or write_for_me", () => {
    const r = validateDocJson(
      doc(
        para(text("x", [{ type: "inkwiseOrigin", attrs: { origin: "user" } }])),
      ),
    );
    expect(r.ok).toBe(false);
  });

  it("rejects content that breaks the schema's content rules", () => {
    expect(validateDocJson(doc(text("bare text at block level"))).ok).toBe(
      false,
    );
    expect(validateDocJson(para(text("not a doc"))).ok).toBe(false);
    expect(validateDocJson({ type: "doc", content: [] }).ok).toBe(false);
  });

  it("rejects input that is not a node object", () => {
    for (const bad of [null, undefined, 42, "doc", [], { content: [] }]) {
      expect(validateDocJson(bad).ok).toBe(false);
    }
  });
});
