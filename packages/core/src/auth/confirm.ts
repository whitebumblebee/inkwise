/**
 * Delete-account confirmation (design §3 `/settings/account/delete`, Requirement 4.3).
 * True only when the typed value, trimmed and lower-cased, equals the account email
 * lower-cased.
 */
export function canDelete(email: string, typed: string): boolean {
  return typed.trim().toLowerCase() === email.toLowerCase();
}
