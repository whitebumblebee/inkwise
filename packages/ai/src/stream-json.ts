/**
 * Incremental scanner for a streamed JSON object of the shape `{ "<itemsKey>": [ ... ] }`.
 *
 * `push(chunk)` returns the raw JSON text of each element of the top-level `itemsKey`
 * array that became complete with this chunk, in order. The caller parses and validates
 * each one. `finish()` returns the whole buffer for a final `JSON.parse`, plus whether the
 * stream ended cleanly (design §9).
 *
 * The scanner tracks strings, escapes and container depth. It is not a validator: it
 * finds element boundaries, and the gateway's `JSON.parse` + Zod check decides validity.
 *
 * - Only the `itemsKey` that is a direct key of the top-level object counts. The same name
 *   deeper in the tree, or inside a string, is ignored.
 * - If `itemsKey` appears twice at the top level, only the first array streams.
 * - Chunks are JavaScript strings (UTF-16). A surrogate pair split across two chunks is
 *   rejoined in the buffer; element boundaries fall only on ASCII structural characters,
 *   so a returned element never splits a pair.
 */

export type ScanStatus =
  /** The top-level object closed and only whitespace followed. */
  | "complete"
  /** The stream ended inside a value (or was empty). */
  | "truncated"
  /** Non-whitespace text followed the closed top-level object. */
  | "trailing_data"
  /** The first non-whitespace character was not `{`. */
  | "not_object";

export interface ScanResult {
  /** Every chunk pushed, joined. */
  buffer: string;
  status: ScanStatus;
  /** True once a top-level `itemsKey` array was opened. */
  itemsFound: boolean;
  /** True once that array was closed. */
  itemsClosed: boolean;
  /** How many elements `push` returned in total. */
  itemCount: number;
  /** Raw text of an element that had started but not finished, if any. */
  partialItem: string | null;
}

export interface ItemScanner {
  push(chunk: string): string[];
  finish(): ScanResult;
}

const isWs = (c: string): boolean =>
  c === " " || c === "\n" || c === "\r" || c === "\t";

export function createItemScanner(itemsKey: string): ItemScanner {
  let buf = "";
  let pos = 0;

  let started = false;
  let notObject = false;
  let topClosed = false;
  let trailing = false;

  let depth = 0;
  let inString = false;
  let escaped = false;
  let stringStart = -1;
  let stringIsKey = false;

  /** At depth 1: the next string is a key. */
  let expectKey = false;
  /** At depth 1: the last key was `itemsKey` and its value hasn't started yet. */
  let pendingItems = false;

  let items: "none" | "open" | "closed" = "none";
  let itemStart = -1;
  let itemIsPrimitive = false;
  let itemCount = 0;

  const itemsOpenAtTop = (): boolean => items === "open" && depth === 2;

  function push(chunk: string): string[] {
    buf += chunk;
    const out: string[] = [];
    const emit = (end: number): void => {
      out.push(buf.slice(itemStart, end));
      itemCount += 1;
      itemStart = -1;
      itemIsPrimitive = false;
    };

    for (; pos < buf.length; pos++) {
      const c = buf[pos] as string;

      if (inString) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') {
          inString = false;
          if (stringIsKey) {
            let key: string | undefined;
            try {
              key = JSON.parse(buf.slice(stringStart, pos + 1)) as string;
            } catch (e) {
              if (!(e instanceof SyntaxError)) throw e;
              key = undefined; // a malformed key can't equal itemsKey
            }
            expectKey = false;
            pendingItems = key === itemsKey && items === "none";
          } else if (itemsOpenAtTop() && itemStart !== -1) {
            emit(pos + 1); // a string element of the items array
          }
        }
        continue;
      }

      if (notObject) continue;
      if (topClosed) {
        if (!isWs(c)) trailing = true;
        continue;
      }

      // A primitive element (number, true, false, null) ends at whitespace, ',' or ']'.
      if (
        itemIsPrimitive &&
        itemsOpenAtTop() &&
        (isWs(c) || c === "," || c === "]")
      ) {
        emit(pos);
      }
      if (isWs(c)) continue;

      if (!started) {
        started = true;
        if (c !== "{") {
          notObject = true;
          continue;
        }
      }

      // The start of a new element of the items array.
      if (itemsOpenAtTop() && itemStart === -1 && c !== "," && c !== "]") {
        itemStart = pos;
        itemIsPrimitive = c !== "{" && c !== "[" && c !== '"';
      }

      if (depth === 1 && c !== ":" && c !== '"') {
        // Any value other than a key string consumes the pending key.
        if (c === "[" && pendingItems) items = "open";
        pendingItems = false;
      }

      switch (c) {
        case '"':
          inString = true;
          stringStart = pos;
          stringIsKey = depth === 1 && expectKey;
          if (depth === 1 && !stringIsKey) pendingItems = false;
          break;
        case "{":
        case "[":
          depth += 1;
          if (depth === 1) expectKey = true;
          break;
        case "}":
        case "]":
          depth -= 1;
          if (itemsOpenAtTop() && itemStart !== -1) emit(pos + 1);
          else if (items === "open" && depth === 1) items = "closed";
          if (depth === 0) topClosed = true;
          break;
        case ",":
          if (depth === 1) expectKey = true;
          break;
        default:
          break;
      }
    }
    return out;
  }

  function finish(): ScanResult {
    let status: ScanStatus;
    if (notObject) status = "not_object";
    else if (!started || !topClosed || inString) status = "truncated";
    else if (trailing) status = "trailing_data";
    else status = "complete";
    return {
      buffer: buf,
      status,
      itemsFound: items !== "none",
      itemsClosed: items === "closed",
      itemCount,
      partialItem: itemStart === -1 ? null : buf.slice(itemStart),
    };
  }

  return { push, finish };
}
