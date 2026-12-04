import { Schema } from "prosemirror-model";

// The one document schema shared by the editor (spec 02), the sync server and the seed.
// Names follow TipTap's StarterKit defaults (camelCase) so spec 02's extensions map one to
// one. Pure data: no DOM, no window, no toDOM/parseDOM (the editor's TipTap extensions own
// rendering).

export const HEADING_LEVELS = [1, 2, 3] as const;
export const INKWISE_ORIGINS = ["show_me", "write_for_me"] as const;
export type InkwiseOrigin = (typeof INKWISE_ORIGINS)[number];

const ALLOWED_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/** True when `href` is an absolute URL whose scheme is http, https or mailto. */
export function isAllowedHref(href: unknown): href is string {
  if (typeof href !== "string") return false;
  if (!URL.canParse(href)) return false;
  return ALLOWED_PROTOCOLS.has(new URL(href).protocol);
}

export const docSchema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*" },
    heading: {
      group: "block",
      content: "inline*",
      defining: true,
      attrs: {
        level: {
          default: 1,
          validate: (v: unknown) => {
            if (!(HEADING_LEVELS as readonly unknown[]).includes(v)) {
              throw new RangeError("heading level must be 1, 2 or 3");
            }
          },
        },
      },
    },
    blockquote: { group: "block", content: "block+", defining: true },
    bulletList: { group: "block list", content: "listItem+" },
    orderedList: {
      group: "block list",
      content: "listItem+",
      attrs: {
        start: {
          default: 1,
          validate: (v: unknown) => {
            if (!Number.isInteger(v)) throw new RangeError("orderedList start must be an integer");
          },
        },
      },
    },
    listItem: { content: "paragraph block*", defining: true },
    hardBreak: { group: "inline", inline: true, selectable: false },
    text: { group: "inline" },
  },
  marks: {
    bold: {},
    italic: {},
    link: {
      inclusive: false,
      attrs: {
        href: {
          validate: (v: unknown) => {
            if (!isAllowedHref(v)) throw new RangeError("link href scheme not allowed");
          },
        },
      },
    },
    // Labels Inkwise-written text so "Written by Inkwise" survives edits and sync. Not
    // inclusive: what the writer types next to it is the writer's own.
    inkwiseOrigin: {
      inclusive: false,
      attrs: {
        origin: {
          validate: (v: unknown) => {
            if (!(INKWISE_ORIGINS as readonly unknown[]).includes(v)) {
              throw new RangeError('inkwiseOrigin origin must be "show_me" or "write_for_me"');
            }
          },
        },
      },
    },
  },
});

export type DocSchema = typeof docSchema;

/** ProseMirror JSON as produced by `Node.toJSON()` for this schema. */
export interface DocJson {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocJson[];
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  text?: string;
}
