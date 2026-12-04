import type { GateConfig } from "./gate.ts";

export const DEFAULT_SIGNUP_CAP = 200;

/**
 * Reads the signup gate config from the environment (3.1). `SIGNUP_CAP` is a non-negative
 * integer written in plain decimal digits; unset or blank means 200; anything else throws,
 * so the service fails at startup. `SIGNUP_ALLOWLIST` is split on commas and whitespace,
 * trimmed, lower-cased, with empty entries dropped. Errors never include allowlist emails.
 */
export function readGateConfig(
  env: Readonly<Record<string, string | undefined>>,
): GateConfig {
  return { cap: readCap(env.SIGNUP_CAP), allowlist: readAllowlist(env.SIGNUP_ALLOWLIST) };
}

function readCap(raw: string | undefined): number {
  const value = raw?.trim() ?? "";
  if (value === "") return DEFAULT_SIGNUP_CAP;
  const cap = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(cap)) {
    throw new Error(
      `SIGNUP_CAP must be a non-negative integer, got ${JSON.stringify(value)}`,
    );
  }
  return cap;
}

function readAllowlist(raw: string | undefined): ReadonlySet<string> {
  return new Set(
    (raw ?? "")
      .split(/[\s,]+/)
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry !== ""),
  );
}
