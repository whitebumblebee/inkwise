import { Node } from "prosemirror-model";
import { docSchema, isAllowedHref } from "./schema.ts";

export type ValidateResult = { ok: true; doc: Node } | { ok: false; error: string };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Walks the JSON first so unknown names and unsafe links get a precise error. */
function findProblem(json: unknown): string | null {
  if (!isObject(json) || typeof json.type !== "string") return "invalid node: expected an object with a string type";
  if (!(json.type in docSchema.nodes)) return `unknown node "${json.type}"`;
  if (json.marks !== undefined) {
    if (!Array.isArray(json.marks)) return "invalid marks: expected an array";
    for (const mark of json.marks) {
      if (!isObject(mark) || typeof mark.type !== "string") return "invalid mark: expected an object with a string type";
      if (!(mark.type in docSchema.marks)) return `unknown mark "${mark.type}"`;
      if (mark.type === "link" && !(isObject(mark.attrs) && isAllowedHref(mark.attrs.href))) {
        return "link href scheme not allowed";
      }
    }
  }
  if (json.content !== undefined) {
    if (!Array.isArray(json.content)) return "invalid content: expected an array";
    for (const child of json.content) {
      const problem = findProblem(child);
      if (problem) return problem;
    }
  }
  return null;
}

/**
 * Validates ProseMirror JSON against the Doc_Schema (Requirements 12.5, 12.6). Rejects an
 * unknown node or mark by name, a link whose href is not http, https or mailto, a top node
 * other than `doc`, and anything `Node.fromJSON(...).check()` rejects.
 */
export function validateDocJson(json: unknown): ValidateResult {
  const problem = findProblem(json);
  if (problem) return { ok: false, error: problem };
  if ((json as { type: string }).type !== "doc") return { ok: false, error: "top node must be doc" };
  try {
    const doc = Node.fromJSON(docSchema, json);
    doc.check();
    return { ok: true, doc };
  } catch (e) {
    // prosemirror-model reports invalid content and attributes as RangeError; anything
    // else is a bug and must surface.
    if (e instanceof RangeError) return { ok: false, error: e.message };
    throw e;
  }
}
