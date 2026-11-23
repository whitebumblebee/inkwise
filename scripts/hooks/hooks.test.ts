import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const dir = import.meta.dirname;
function run(script: string, command: string, env: Record<string, string> = {}) {
  const r = spawnSync("bash", [resolve(dir, script)], {
    input: JSON.stringify({ tool_name: "execute_bash", tool_input: { command } }),
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env },
  });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}
const denied = (out: string) => out.includes('"behavior":"deny"');

describe("deny-commit-and-secrets (PermissionRequest)", () => {
  it.each([
    "git commit -m wip",
    "git add . && git push origin main",
    "git -C apps/web commit --amend",
    "cat .env.local",
    "source .envrc",
    "echo $GEMINI_API_KEY",
    "printenv",
    "gcloud secrets versions access latest --secret=staging-database-url",
    "gcloud auth print-access-token",
  ])("denies: %s", (cmd) => {
    expect(denied(run("deny-commit-and-secrets.sh", cmd).out)).toBe(true);
  });

  it.each(["git status", "git diff --stat", "git log --oneline", "cat .env.example", "pnpm gate", "echo committed"])(
    "leaves the normal prompt for: %s",
    (cmd) => {
      const r = run("deny-commit-and-secrets.sh", cmd);
      expect(r.code).toBe(0);
      expect(r.out).toBe("");
    },
  );
});

describe("guard-gcloud (PreToolUse)", () => {
  it("blocks gcloud without the Inkwise config", () => {
    expect(run("guard-gcloud.sh", "gcloud run services list").code).toBe(2);
  });

  it("blocks another account's gcloud config", () => {
    expect(run("guard-gcloud.sh", 'CLOUDSDK_CONFIG="$HOME/.config/gcloud" gcloud projects list').code).toBe(2);
  });

  it("blocks an explicit --project that isn't the Inkwise project", () => {
    const r = run("guard-gcloud.sh", 'CLOUDSDK_CONFIG="$HOME/.config/gcloud-inkwise" gcloud run services list --project someone-else');
    expect(r.code).toBe(2);
    expect(r.err).toContain("someone-else");
  });

  it("ignores commands that don't reach Google Cloud", () => {
    expect(run("guard-gcloud.sh", "pnpm build").code).toBe(0);
  });
});
