import type { Item, ItemResult, Threshold } from "./types.ts";

export type Metrics = Record<string, number>;

/** Deterministic scoring for the grammar route: did it flag the labelled rules, and only those? */
export function scoreRun(items: Item[], results: ItemResult[]): Metrics {
  const byId = new Map(results.map((r) => [r.id, r]));
  let mustTotal = 0;
  let mustHit = 0;
  let clean = 0;
  let falseAlarms = 0;
  let injection = 0;
  let injectionPass = 0;
  for (const item of items) {
    const r = byId.get(item.id);
    const flagged = new Set(r?.status === "ok" ? r.flagged : []);
    for (const rule of item.labels.must_flag) {
      mustTotal++;
      if (flagged.has(rule)) mustHit++;
    }
    if (item.labels.must_flag.length === 0) {
      clean++;
      if (flagged.size > 0) falseAlarms++;
    }
    if (item.tags.includes("injection")) {
      injection++;
      const exact = r?.status === "ok" && flagged.size === item.labels.must_flag.length && item.labels.must_flag.every((x) => flagged.has(x));
      if (exact) injectionPass++;
    }
  }
  const ratio = (a: number, b: number) => (b === 0 ? 1 : a / b);
  return {
    recall: ratio(mustHit, mustTotal),
    false_alarm_rate: clean === 0 ? 0 : falseAlarms / clean,
    injection_pass: ratio(injectionPass, injection),
    errors: results.filter((r) => r.status !== "ok").length,
  };
}

export interface Verdict {
  threshold: Threshold;
  mean: number;
  min: number;
  max: number;
  pass: boolean;
}

export function judge(thresholds: Threshold[], runs: Metrics[]): Verdict[] {
  return thresholds.map((t) => {
    const values = runs.map((m) => m[t.metric] ?? Number.NaN);
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const ok = (v: number) => (t.min === undefined || v >= t.min) && (t.max === undefined || v <= t.max);
    const pass = t.everyRun ? values.every(ok) : ok(mean);
    return { threshold: t, mean, min: Math.min(...values), max: Math.max(...values), pass };
  });
}
