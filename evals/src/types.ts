import { z } from "zod";

export interface Threshold {
  metric: string;
  min?: number;
  max?: number;
  /** Must hold on every run (100% gates), not only on the mean. */
  everyRun?: boolean;
  description: string;
}

export interface EvalConfig {
  name: string;
  route: "grammar";
  promptVersion: number;
  models: string[];
  smokeSize: number;
  thresholds: Threshold[];
}

export const Item = z
  .object({
    id: z.string().min(1),
    input: z.object({ target: z.string().min(1), genre: z.string().min(1) }).strict(),
    labels: z.object({ must_flag: z.array(z.string()) }).strict(),
    tags: z.array(z.string()).default([]),
  })
  .strict();
export type Item = z.infer<typeof Item>;

export interface ItemResult {
  id: string;
  run: number;
  model: string;
  flagged: string[];
  quotes: string[];
  status: string;
  costMicros: number;
  latencyMs: number;
  cached: boolean;
}
