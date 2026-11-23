import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Short-lived document token (HS256 JWT) issued by apps/web for one user and one document.
 * Sync authenticates with this, never with cookies (run.app is a public suffix).
 */
export interface DocClaims {
  sub: string;
  doc: string;
  exp: number;
  iat: number;
}

const MAX_LIFETIME_S = 5 * 60;
const b64url = (b: Buffer) => b.toString("base64url");

export function signDocToken(claims: DocClaims, secret: string): string {
  const head = b64url(Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64url(Buffer.from(JSON.stringify(claims)));
  const sig = b64url(createHmac("sha256", secret).update(`${head}.${body}`).digest());
  return `${head}.${body}.${sig}`;
}

export function verifyDocToken(token: string, secret: string, nowMs: number): DocClaims | null {
  if (secret.length < 32) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [head, body, sig] = parts as [string, string, string];
  let header: { alg?: string };
  let claims: Partial<DocClaims>;
  try {
    header = JSON.parse(Buffer.from(head, "base64url").toString("utf8"));
    claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (header.alg !== "HS256") return null;
  const expected = createHmac("sha256", secret).update(`${head}.${body}`).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const now = Math.floor(nowMs / 1000);
  if (typeof claims.sub !== "string" || typeof claims.doc !== "string") return null;
  if (typeof claims.exp !== "number" || typeof claims.iat !== "number") return null;
  if (claims.exp <= now || claims.iat > now + 30 || claims.exp - claims.iat > MAX_LIFETIME_S) return null;
  return claims as DocClaims;
}
