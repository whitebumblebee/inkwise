import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { DocJson } from "./schema.ts";
import { docToYDoc, yDocToDoc } from "./yjs.ts";

const text = (t: string, marks?: DocJson["marks"]): DocJson =>
  marks ? { type: "text", text: t, marks } : { type: "text", text: t };
const p = (...content: DocJson[]): DocJson =>
  content.length ? { type: "paragraph", content } : { type: "paragraph" };

// Canonical ProseMirror JSON (Node.toJSON()): default attrs present, marks in schema order.
const rich: DocJson = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2 }, content: [text("Chapter one")] },
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            p(text("Outer")),
            {
              type: "orderedList",
              attrs: { start: 3 },
              content: [{ type: "listItem", content: [p(text("Inner"))] }],
            },
          ],
        },
      ],
    },
    p(
      text("Read "),
      text("the guide", [{ type: "link", attrs: { href: "https://inkwise.io/guide" } }]),
      text(" and "),
      text("this line", [{ type: "inkwiseOrigin", attrs: { origin: "write_for_me" } }]),
      text("."),
    ),
    {
      type: "blockquote",
      content: [p(text("Plain "), text("bold", [{ type: "bold" }]), text("both", [{ type: "bold" }, { type: "italic" }]))],
    },
    p(text("Line one"), { type: "hardBreak" }, text("line two")),
  ],
};

const emptyDoc: DocJson = { type: "doc", content: [p()] };

describe("docToYDoc / yDocToDoc", () => {
  it.each([
    ["a heading, nested lists, a link, an inkwiseOrigin mark, mixed marks and a hardBreak", rich],
    ["an empty document", emptyDoc],
  ])("round-trips %s", (_name, json) => {
    expect(yDocToDoc(docToYDoc(json), "default")).toEqual(json);
  });

  it("survives encoding the Y.Doc as an update and applying it to a fresh Y.Doc", () => {
    const fresh = new Y.Doc();
    Y.applyUpdate(fresh, Y.encodeStateAsUpdate(docToYDoc(rich)));
    expect(yDocToDoc(fresh)).toEqual(rich);
  });

  it("writes to TipTap's default field unless another is given", () => {
    expect(docToYDoc(rich).getXmlFragment("default").length).toBe(5);
    const titled = docToYDoc(rich, "body");
    expect(titled.getXmlFragment("default").length).toBe(0);
    expect(yDocToDoc(titled, "body")).toEqual(rich);
  });

  it("writes elements with attributes and text runs with marks as formatting", () => {
    const fragment = docToYDoc(rich).getXmlFragment("default");
    const heading = fragment.get(0) as Y.XmlElement;
    expect(heading.nodeName).toBe("heading");
    expect(heading.getAttributes()).toEqual({ level: 2 });

    const linkPara = fragment.get(2) as Y.XmlElement;
    expect(linkPara.length).toBe(1); // adjacent text nodes share one Y.XmlText
    expect((linkPara.get(0) as Y.XmlText).toDelta()).toEqual([
      { insert: "Read " },
      { insert: "the guide", attributes: { link: { href: "https://inkwise.io/guide" } } },
      { insert: " and " },
      { insert: "this line", attributes: { inkwiseOrigin: { origin: "write_for_me" } } },
      { insert: "." },
    ]);

    const quotePara = (fragment.get(3) as Y.XmlElement).get(0) as Y.XmlElement;
    expect((quotePara.get(0) as Y.XmlText).toDelta()).toEqual([
      { insert: "Plain " },
      { insert: "bold", attributes: { bold: {} } },
      { insert: "both", attributes: { bold: {}, italic: {} } },
    ]);

    const breakPara = fragment.get(4) as Y.XmlElement;
    expect(breakPara.toArray().map((c) => (c instanceof Y.XmlElement ? c.nodeName : "#text"))).toEqual([
      "#text",
      "hardBreak",
      "#text",
    ]);
  });

  it("reads an empty fragment as one empty paragraph", () => {
    expect(yDocToDoc(new Y.Doc())).toEqual(emptyDoc);
  });

  it("rejects an invalid document by name instead of writing it", () => {
    expect(() => docToYDoc({ type: "doc", content: [{ type: "table" }] })).toThrow('unknown node "table"');
  });

  it("refuses to read an unknown element instead of dropping it", () => {
    const ydoc = new Y.Doc();
    ydoc.getXmlFragment("default").insert(0, [new Y.XmlElement("table")]);
    expect(() => yDocToDoc(ydoc)).toThrow('unknown node "table"');
  });
});
