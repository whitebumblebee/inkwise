import { decrypt, encrypt } from "@inkwise/core/crypto";

/**
 * Field codec (Requirements 7.2, 7.3). Every encrypted column, by table. A test checks this
 * list against the schema, so a new `_enc` column must be added here before it can be used.
 */
export const ENC_COLUMNS = {
  book: ["title_enc"],
  document: ["title_enc", "intent_enc"],
  revision: ["name_enc", "state_enc"],
  suggestion: [
    "quote_enc",
    "what_is_wrong_enc",
    "pointer_enc",
    "rewrite_enc",
    "evidence_enc",
  ],
  writer_profile: ["traits_enc", "summary_enc"],
} as const;

export type EncTable = keyof typeof ENC_COLUMNS;
export type EncColumn<T extends EncTable> = (typeof ENC_COLUMNS)[T][number];

export interface FieldCodec {
  seal<T extends EncTable>(
    table: T,
    column: EncColumn<T>,
    rowId: string,
    value: string | Uint8Array,
  ): Buffer;
  open<T extends EncTable>(
    table: T,
    column: EncColumn<T>,
    rowId: string,
    blob: Uint8Array,
  ): string;
  openBytes<T extends EncTable>(
    table: T,
    column: EncColumn<T>,
    rowId: string,
    blob: Uint8Array,
  ): Buffer;
}

/**
 * Seals and opens one user's fields with that user's data key and the AAD
 * `user_id|table|column|row_id`, so a ciphertext copied to another row, column or user
 * fails with a DecryptError (which never carries the data).
 */
export function createCodec(dek: Buffer, userId: string): FieldCodec {
  const aad = (table: string, column: string, rowId: string) => ({
    userId,
    table,
    column,
    rowId,
  });
  return {
    seal: (table, column, rowId, value) =>
      encrypt(dek, value, aad(table, column, rowId)),
    open: (table, column, rowId, blob) =>
      decrypt(dek, blob, aad(table, column, rowId)).toString("utf8"),
    openBytes: (table, column, rowId, blob) =>
      decrypt(dek, blob, aad(table, column, rowId)),
  };
}
