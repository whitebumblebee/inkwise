import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  Gateway,
  GeminiProvider,
  grammarRoute,
  MemoryBudgetStore,
  type UsageEvent,
} from "@inkwise/ai";
import { cacheKey, EvalCache } from "./cache.ts";
import { judge, scoreRun, type Metrics } from "./score.ts";
import { Item, type EvalConfig, type ItemResult } from "./types.ts";
import { summariseUsage } from "./usage.ts";

/**
 * `pnpm eval <name> [--smoke] [--runs N]`
 * Full run: 3 runs per item. Smoke: the first `smokeSize` items, 1 run.
 * Writes docs/evals/<name>/<YYYY-MM-DD>[-smoke].md. Exit code 1 if a threshold fails.
 * Runs in env=eval with its own daily cap. Never logs item text.
 */
const ROOT = resolve(import.meta.dirname, "../..");
if (existsSync(resolve(ROOT, ".env.local")))
  process.loadEnvFile(resolve(ROOT, ".env.local"));
const args = process.argv.slice(2);
const name = args.find((a) => !a.startsWith("--"));
if (!name) {
  console.error("usage: pnpm eval <name> [--smoke] [--runs N]");
  process.exit(2);
}
const smoke = args.includes("--smoke");
const runs = smoke ? 1 : Number(args[args.indexOf("--runs") + 1] ?? 3) || 3;

const config = (await import(resolve(ROOT, "evals", name, "eval.config.ts")))
  .default as EvalConfig;
const all = readFileSync(resolve(ROOT, "evals", name, "dataset.jsonl"), "utf8")
  .split("\n")
  .filter((l) => l.trim())
  .map((l) => Item.parse(JSON.parse(l)));
const items = smoke ? all.slice(0, config.smokeSize) : all;

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  console.error(
    "GEMINI_API_KEY is not set. Evals need a paid-tier key (see .env.example).",
  );
  process.exit(2);
}
const usage: UsageEvent[] = [];
const gateway = new Gateway({
  env: "eval",
  providers: { gemini: new GeminiProvider(apiKey) },
  budget: new MemoryBudgetStore(),
  usage: { record: async (e) => void usage.push(e) },
});
const route = grammarRoute(gateway, { promptVersion: config.promptVersion });
const cache = new EvalCache(resolve(ROOT, "evals/.cache"));

const report: string[] = [];
let failed = false;
for (const model of config.models) {
  const perRun: Metrics[] = [];
  const results: ItemResult[] = [];
  for (let run = 0; run < runs; run++) {
    const runResults: ItemResult[] = [];
    for (const item of items) {
      const key = cacheKey({
        route: config.route,
        promptVersion: route.version,
        model,
        config: route.prompt.meta,
        input: item.input,
        run,
      });
      const hit = cache.get<ItemResult>(key);
      if (hit) {
        runResults.push({ ...hit, cached: true });
        continue;
      }
      let r: ItemResult;
      const started = Date.now();
      try {
        const { result, suggestions } = await route.run({
          ...item.input,
          userId: null,
          model,
        });
        r = {
          id: item.id,
          run,
          model,
          flagged: [...new Set(suggestions.map((s) => s.rule_id))],
          quotes: suggestions.map((s) => s.quote),
          status: result.status,
          costMicros: result.usage.costMicros,
          latencyMs: result.usage.latencyMs,
          cached: false,
        };
        cache.set(key, r);
      } catch (error) {
        // Recorded as a failed item (scored as a miss); not cached, so a rerun retries it.
        const err = error as Error & { httpStatus?: number };
        const status = err.httpStatus
          ? `${err.name}(${err.httpStatus})`
          : err.name;
        r = {
          id: item.id,
          run,
          model,
          flagged: [],
          quotes: [],
          status,
          costMicros: 0,
          latencyMs: Date.now() - started,
          cached: false,
        };
      }
      runResults.push(r);
    }
    perRun.push(scoreRun(items, runResults));
    results.push(...runResults);
  }

  const verdicts = judge(config.thresholds, perRun);
  failed ||= verdicts.some((v) => !v.pass);
  const fresh = results.filter((r) => !r.cached);
  const cost = fresh.reduce((s, r) => s + r.costMicros, 0) / 1e6;
  const lat = fresh.map((r) => r.latencyMs).sort((a, b) => a - b);
  const pct = (p: number) =>
    lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))] : 0;
  const pct100 = (x: number) => `${(x * 100).toFixed(1)}%`;

  report.push(
    `## ${model}`,
    "",
    `Prompt \`${route.version}\` · ${items.length} items × ${runs} run(s) · ${results.length - fresh.length} cached, ${fresh.length} new`,
    "",
    "| Metric | Threshold | Mean | Min | Max | Result |",
    "|---|---|---|---|---|---|",
    ...verdicts.map(
      (v) =>
        `| ${v.threshold.metric} — ${v.threshold.description} | ${v.threshold.min !== undefined ? `≥ ${pct100(v.threshold.min)}` : `≤ ${pct100(v.threshold.max ?? 0)}`}${v.threshold.everyRun ? " every run" : ""} | ${pct100(v.mean)} | ${pct100(v.min)} | ${pct100(v.max)} | ${v.pass ? "PASS" : "**FAIL**"} |`,
    ),
    "",
    `Cost of new calls: $${cost.toFixed(4)} (judge: none, deterministic scoring) · latency p50 ${pct(0.5)} ms, p95 ${pct(0.95)} ms · provider errors: ${perRun.reduce((s, m) => s + (m.errors ?? 0), 0)}`,
    "",
    "| Item | Tags | Expected | Flagged (per run) |",
    "|---|---|---|---|",
    ...items.map((it) => {
      const rs = results.filter((r) => r.id === it.id);
      return `| ${it.id} | ${it.tags.join(", ")} | ${it.labels.must_flag.join(", ") || "—"} | ${rs.map((r) => (r.status === "ok" ? r.flagged.join("+") || "—" : r.status)).join(" / ")} |`;
    }),
    "",
  );
}

// Usage from the in-memory sink (Requirement 16.7): this run's new calls only, cache hits make none.
const totals = summariseUsage(usage);
report.push(
  "## Usage (in-memory events, this run)",
  "",
  "| Route | Model | Calls | Failed | Tokens in | Cached | Out | Thinking | Cost | Cached share |",
  "|---|---|---|---|---|---|---|---|---|---|",
  ...(totals.length
    ? totals.map(
        (t) =>
          `| ${t.route} | ${t.model} | ${t.calls} | ${t.failedCalls} | ${t.tokensIn} | ${t.tokensCached} | ${t.tokensOut} | ${t.tokensThinking} | $${(t.costMicros / 1e6).toFixed(4)} | ${(t.cachedShare * 100).toFixed(1)}% |`,
      )
    : ["| — | — | 0 | 0 | 0 | 0 | 0 | 0 | $0.0000 | — |"]),
  "",
);

const day = new Date().toISOString().slice(0, 10);
const out = resolve(
  ROOT,
  "docs/evals",
  name,
  `${day}${smoke ? "-smoke" : ""}.md`,
);
mkdirSync(resolve(out, ".."), { recursive: true });
writeFileSync(
  out,
  [`# Eval: ${name} (${day}${smoke ? ", smoke" : ""})`, "", ...report].join(
    "\n",
  ),
);
console.log(report.join("\n"));
console.log(`\nwrote ${out}`);
process.exit(failed ? 1 : 0);
