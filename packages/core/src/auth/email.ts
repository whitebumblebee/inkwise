import { z } from "zod";
import { INVALID_EMAIL_MESSAGE } from "./messages.ts";

/**
 * The sign-in email check (design §3, Requirement 1.10 and its edge cases). Surrounding
 * whitespace from the form field is trimmed and the address lower-cased (the adapter keys
 * tokens by `lower(identifier)`). Whitespace inside the address is rejected explicitly,
 * so the rule doesn't depend on the exact `z.email()` regex (its documented pattern
 * lists a space in the local-part class).
 */
export const signInEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(/^\S+$/)
  .pipe(z.email());

export type ParsedEmail =
  | { readonly ok: true; readonly email: string }
  | { readonly ok: false; readonly message: string };

export function parseEmail(raw: unknown): ParsedEmail {
  const result = signInEmailSchema.safeParse(raw);
  return result.success
    ? { ok: true, email: result.data }
    : { ok: false, message: INVALID_EMAIL_MESSAGE };
}
