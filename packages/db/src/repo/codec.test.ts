import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { DecryptError, encrypt, newDataKey } from "@inkwise/core/crypto";
import { describe, expect, it } from "vitest";
import * as schema from "../schema/index.ts";
import { createCodec, ENC_COLUMNS } from "./codec.ts";

// Requirements 7.2, 7.3: every _enc column is sealed and opened with the AAD
// user_id|table|column|row_id.
const userId = "0190f5a0-0000-7000-8000-00000000000a";
const rowId = "0190f5a0-0000-7000-8000-00000000000b";

describe("field codec", () => {
  it("knows every _enc column in the schema, and only those", () => {
    const fromSchema: Record<string, string[]> = {};
    for (const t of Object.values(schema) as unknown[]) {
      if (!is(t, PgTable)) continue;
      const c = getTableConfig(t);
      const enc = c.columns.map((col) => col.name).filter((n) => n.endsWith("_enc")).sort();
      if (enc.length) fromSchema[c.name] = enc;
    }
    const known = Object.fromEntries(
      Object.entries(ENC_COLUMNS).map(([t, cols]) => [t, [...cols].sort()]),
    );
    expect(known).toEqual(fromSchema);
  });

  it("opens what it sealed, with the AAD user_id|table|column|row_id", () => {
    const dek = newDataKey();
    const codec = createCodec(dek, userId);
    const blob = codec.seal("document", "title_enc", rowId, "My draft ✍️");
    expect(codec.open("document", "title_enc", rowId, blob)).toBe("My draft ✍️");
    // The same AAD built by hand opens it too: the codec uses exactly that AAD.
    const manual = encrypt(dek, "x", { userId, table: "document", column: "title_enc", rowId });
    expect(codec.open("document", "title_enc", rowId, manual)).toBe("x");
  });

  it("refuses a ciphertext moved to another row, column or user, without echoing data", () => {
    const dek = newDataKey();
    const codec = createCodec(dek, userId);
    const blob = codec.seal("document", "title_enc", rowId, "secret title");
    const otherRow = "0190f5a0-0000-7000-8000-00000000000c";
    const attempts = [
      () => codec.open("document", "title_enc", otherRow, blob),
      () => codec.open("document", "intent_enc", rowId, blob),
      () => createCodec(dek, otherRow).open("document", "title_enc", rowId, blob),
    ];
    for (const attempt of attempts) {
      let error: unknown;
      try {
        attempt();
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(DecryptError);
      const message = (error as Error).message;
      expect(message).not.toContain("secret title");
      expect(message).not.toContain(blob.toString("hex").slice(0, 16));
      expect(message).not.toContain(blob.toString("base64").slice(0, 16));
    }
  });

  it("keeps binary columns binary", () => {
    const codec = createCodec(newDataKey(), userId);
    const bytes = new Uint8Array([0, 1, 2, 255]);
    const blob = codec.seal("revision", "state_enc", rowId, bytes);
    expect([...codec.openBytes("revision", "state_enc", rowId, blob)]).toEqual([0, 1, 2, 255]);
  });
});
