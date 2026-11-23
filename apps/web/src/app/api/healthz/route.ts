export const dynamic = "force-dynamic";

/** Liveness for Cloud Run and the uptime check. No dependencies, no data. */
export function GET() {
  return Response.json({ ok: true, service: "web", env: process.env.INKWISE_ENV ?? "local" });
}
