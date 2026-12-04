import { Fragment, Node } from "prosemirror-model";
import * as Y from "yjs";
import { docSchema, type DocJson } from "./schema.ts";
import { validateDocJson } from "./validate.ts";

// Writes and reads the Y.XmlFragment format that y-prosemirror (1.3.7, src/lib.js and
// src/plugins/sync-plugin.js) and TipTap's Collaboration extension use, without depending on
// y-prosemirror at runtime (it pulls in prosemirror-view; design §8, Requirement 12.2):
// - each non-text node is a Y.XmlElement named after the node type, with every attribute
//   whose value is not null set via setAttribute (defaults included, as `node.attrs` holds
//   them);
// - each run of adjacent text nodes is one Y.XmlText; each text node is a delta insert whose
//   formatting attributes are `{ [markName]: mark.attrs }` (`{}` for marks without attrs);
// - non-text nodes inside a textblock (hardBreak) are Y.XmlElements between the Y.XmlText runs;
// - the doc node itself is the Y.XmlFragment, so it carries no attributes.
// y-prosemirror names a mark that does not exclude itself `<name>--<hash>`; every mark in
// this schema excludes itself, so names are written plain and a hash suffix is stripped on
// read.

/** TipTap Collaboration's default `field`. */
export const DEFAULT_FIELD = "default";

const HASHED_MARK_NAME = /(.*)(--[a-zA-Z0-9+/=]{8})$/;

type YChild = Y.XmlElement | Y.XmlText;

function textRunToYText(run: Node[]): Y.XmlText {
  const ytext = new Y.XmlText();
  ytext.applyDelta(
    run.map((node) => {
      const attributes: Record<string, unknown> = {};
      for (const mark of node.marks) attributes[mark.type.name] = mark.attrs;
      return { insert: node.text ?? "", attributes };
    }),
  );
  return ytext;
}

function childrenToY(node: Node): YChild[] {
  const out: YChild[] = [];
  let run: Node[] = [];
  node.forEach((child) => {
    if (child.isText) {
      run.push(child);
      return;
    }
    if (run.length > 0) {
      out.push(textRunToYText(run));
      run = [];
    }
    out.push(elementToY(child));
  });
  if (run.length > 0) out.push(textRunToYText(run));
  return out;
}

function elementToY(node: Node): Y.XmlElement {
  const el = new Y.XmlElement(node.type.name);
  for (const [key, value] of Object.entries(node.attrs)) {
    // y-prosemirror skips null attributes; Y.XmlElement attribute values are plain JSON.
    if (value !== null) el.setAttribute(key, value as string);
  }
  el.insert(0, childrenToY(node));
  return el;
}

/**
 * Builds a Y.Doc whose `field` fragment holds `json` in y-prosemirror's format. Throws a
 * RangeError naming the problem when `json` is not a valid Doc_Schema document.
 */
export function docToYDoc(json: DocJson, field: string = DEFAULT_FIELD): Y.Doc {
  const result = validateDocJson(json);
  if (!result.ok) throw new RangeError(`invalid document: ${result.error}`);
  const ydoc = new Y.Doc();
  const fragment = ydoc.getXmlFragment(field);
  ydoc.transact(() => {
    fragment.insert(0, childrenToY(result.doc));
  });
  return ydoc;
}

function yTextToNodes(ytext: Y.XmlText): Node[] {
  const delta = ytext.toDelta() as {
    insert: unknown;
    attributes?: Record<string, unknown>;
  }[];
  return delta.map((op) => {
    if (typeof op.insert !== "string") {
      throw new RangeError(
        "unexpected embed in text: the Doc_Schema has no inline embeds",
      );
    }
    const marks = Object.entries(op.attributes ?? {}).map(([name, attrs]) => {
      const markName = HASHED_MARK_NAME.exec(name)?.[1] ?? name;
      if (!(markName in docSchema.marks))
        throw new RangeError(`unknown mark "${markName}"`);
      return docSchema.mark(markName, attrs as Record<string, unknown>);
    });
    return docSchema.text(op.insert, marks);
  });
}

function yChildrenToNodes(parent: Y.XmlFragment | Y.XmlElement): Node[] {
  const nodes: Node[] = [];
  for (const child of parent.toArray()) {
    if (child instanceof Y.XmlText) nodes.push(...yTextToNodes(child));
    else if (child instanceof Y.XmlElement) nodes.push(yElementToNode(child));
    else throw new RangeError("unexpected Yjs type in the document fragment");
  }
  return nodes;
}

function yElementToNode(el: Y.XmlElement): Node {
  const name = el.nodeName;
  if (!(name in docSchema.nodes) || name === "text" || name === "doc") {
    throw new RangeError(`unknown node "${name}"`);
  }
  return docSchema.node(name, el.getAttributes(), yChildrenToNodes(el));
}

/**
 * Reads the `field` fragment of `ydoc` back to ProseMirror JSON. An empty fragment (a new
 * TipTap document) reads as a doc with one empty paragraph. Throws a RangeError instead of
 * dropping content it can't represent: never lose a word.
 */
export function yDocToDoc(ydoc: Y.Doc, field: string = DEFAULT_FIELD): DocJson {
  const children = yChildrenToNodes(ydoc.getXmlFragment(field));
  const doc = docSchema.topNodeType.createAndFill(
    null,
    Fragment.from(children),
  );
  if (doc === null)
    throw new RangeError("fragment content does not fit the Doc_Schema");
  doc.check();
  return doc.toJSON() as DocJson;
}
