import { describe, expect, it } from "vitest";
import { createItemScanner } from "./stream-json.ts";

/** Push each chunk and record what each push returned. */
function run(chunks: string[], key = "suggestions") {
  const s = createItemScanner(key);
  const perPush = chunks.map((c) => s.push(c));
  return { perPush, items: perPush.flat(), result: s.finish() };
}

/** Every single-character split of `text`. */
const byChar = (text: string): string[] => [...text].flatMap((c) => c.split(""));

describe("createItemScanner", () => {
  it("returns each element as soon as it closes, not at the end of the stream", () => {
    const { perPush, result } = run([
      '{"suggestions":[{"quote":"a"}',
      ',{"quote":"b"}',
      "]}",
    ]);
    expect(perPush).toEqual([['{"quote":"a"}'], ['{"quote":"b"}'], []]);
    expect(result.status).toBe("complete");
    expect(result.itemCount).toBe(2);
    expect(result.itemsClosed).toBe(true);
  });

  it("ignores escaped quotes, backslashes and braces inside strings", () => {
    const item = String.raw`{"quote":"she said \"}{ ]\" \\","x":"\\\"[{"}`;
    const text = `{"suggestions":[${item}]}`;
    expect(JSON.parse(text).suggestions[0].quote).toBe('she said "}{ ]" \\');
    const { items, result } = run(byChar(text));
    expect(items).toEqual([item]);
    expect(result.status).toBe("complete");
  });

  it("keeps nested objects and arrays inside one element", () => {
    const item = '{"a":{"b":[1,{"c":[]}]},"d":[[2],[3]]}';
    const { items } = run([`{"suggestions":[${item},[1,[2]],"s",3.5e2,true,null]}`]);
    expect(items).toEqual([item, "[1,[2]]", '"s"', "3.5e2", "true", "null"]);
  });

  it("does not stream the key when it is nested deeper or is a string value", () => {
    const text =
      '{"meta":{"suggestions":[1,2]},"note":"suggestions","x":["suggestions",[9]],' +
      '"suggestions":[{"q":"real"}]}';
    const { items, result } = run(byChar(text));
    expect(items).toEqual(['{"q":"real"}']);
    expect(result.status).toBe("complete");
  });

  it("matches a key written with escapes, after decoding it", () => {
    const { items } = run(['{"sugg\\u0065stions":[1]}']);
    expect(items).toEqual(["1"]);
  });

  it("streams only the first top-level array when the key repeats", () => {
    const { items } = run(['{"suggestions":[1],"suggestions":[2]}']);
    expect(items).toEqual(["1"]);
  });

  it("does not stream a non-array value under the key", () => {
    const { items, result } = run(['{"suggestions":{"a":[1]},"b":1}']);
    expect(items).toEqual([]);
    expect(result.itemsFound).toBe(false);
  });

  it("handles whitespace and newlines between every token", () => {
    const text = ' \n{ \r\n"suggestions" \t:\n [ \n 1 \n, {"a" : "b"}\n ,\t2] \n} \n';
    const { items, result } = run(byChar(text));
    expect(items).toEqual(["1", '{"a" : "b"}', "2"]);
    expect(result.status).toBe("complete");
  });

  it("holds a number back until its delimiter arrives", () => {
    const { perPush } = run(['{"suggestions":[12', "34", ",5]}"]);
    expect(perPush).toEqual([[], [], ["1234", "5"]]);
  });

  it("survives a chunk boundary inside an escape and inside \\uXXXX", () => {
    const item = String.raw`{"q":"a\"b\u00e9\\"}`;
    const text = `{"suggestions":[${item}]}`;
    const cut1 = text.indexOf("\\") + 1; // between "\" and '"'
    const cut2 = text.indexOf("\\u") + 3; // inside the hex digits
    const { items } = run([text.slice(0, cut1), text.slice(cut1, cut2), text.slice(cut2)]);
    expect(items).toEqual([item]);
  });

  it("rejoins a surrogate pair split across chunks", () => {
    const item = '{"q":"ink 🖋️ done"}';
    const text = `{"suggestions":[${item}]}`;
    const high = text.indexOf("🖋") + 1; // after the high surrogate
    const { perPush, items } = run([text.slice(0, high), text.slice(high)]);
    expect(perPush[0]).toEqual([]);
    expect(items).toEqual([item]);
    expect(JSON.parse(items[0] as string).q).toBe("ink 🖋️ done");
  });

  it("handles an empty array", () => {
    const { items, result } = run(['{"suggestions":[]}']);
    expect(items).toEqual([]);
    expect(result).toMatchObject({
      status: "complete",
      itemsFound: true,
      itemsClosed: true,
      itemCount: 0,
      partialItem: null,
    });
  });

  it("reports a truncated stream and the unfinished element", () => {
    const { items, result } = run(['{"suggestions":[{"q":"a"},{"q":"b', "c"]);
    expect(items).toEqual(['{"q":"a"}']);
    expect(result).toMatchObject({
      status: "truncated",
      itemsClosed: false,
      itemCount: 1,
      partialItem: '{"q":"bc',
    });
    expect(result.buffer).toBe('{"suggestions":[{"q":"a"},{"q":"bc');
  });

  it("reports an empty stream as truncated", () => {
    expect(run([]).result.status).toBe("truncated");
    expect(run(["  \n"]).result.status).toBe("truncated");
  });

  it("reports trailing data after the top-level object and streams nothing more", () => {
    const { items, result } = run(['{"suggestions":[1]} ', '{"suggestions":[2]}']);
    expect(items).toEqual(["1"]);
    expect(result.status).toBe("trailing_data");
  });

  it("reports a top level that is not an object", () => {
    const { items, result } = run(['[{"suggestions":[1]}]']);
    expect(items).toEqual([]);
    expect(result.status).toBe("not_object");
  });

  it("returns the whole buffer for a final JSON.parse", () => {
    const text = '{"suggestions":[{"q":"a"}],"summary":"ok"}';
    const { result } = run([text.slice(0, 7), text.slice(7)]);
    expect(JSON.parse(result.buffer)).toEqual({ suggestions: [{ q: "a" }], summary: "ok" });
  });
});
