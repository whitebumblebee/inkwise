import { customType, timestamp, uuid } from "drizzle-orm/pg-core";

/** Ciphertext from @inkwise/core/crypto. Column names end in `_enc`. */
export const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (v) => Buffer.from(v),
});

export const id = () => uuid("id").primaryKey();
export const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
export const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
