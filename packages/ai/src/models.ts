/**
 * The model registry. A model that isn't here can't be called. Prices are USD per
 * million tokens on the paid tier (checked 23 Nov 2026; thinking tokens bill as output).
 * `offeredFor` lists the routes a writer may pick this model for, with the prompt version
 * whose eval it passed. A model is added to `offeredFor` only with an eval result file.
 */
export type Route =
  | "grammar"
  | "style"
  | "review"
  | "reader_replay"
  | "show_me"
  | "ask"
  | "write_for_me"
  | "intent_propose"
  | "profile_update"
  | "judge";

export type Provider = "gemini" | "deepseek" | "openai" | "anthropic";
export type ThinkingLevel = "LOW" | "MEDIUM" | "HIGH" | "XHIGH";

export interface ModelInfo {
  id: string;
  provider: Provider;
  label: string;
  price: {
    input: number;
    cachedInput: number;
    output: number;
    batchDiscount: number;
  };
  thinkingLevels: readonly ThinkingLevel[];
  offeredFor: Partial<
    Record<Route, { promptVersion: string; evalResult: string }>
  >;
}

export const MODELS = {
  "gemini-4-neon": {
    id: "gemini-4-neon",
    provider: "gemini",
    label: "Gemini 4 Neon",
    price: { input: 3, cachedInput: 0.15, output: 15, batchDiscount: 0.5 },
    thinkingLevels: ["LOW", "MEDIUM", "HIGH", "XHIGH"],
    offeredFor: {},
  },
  "gemini-4-hydrogen": {
    id: "gemini-4-hydrogen",
    provider: "gemini",
    label: "Gemini 4 Hydrogen",
    price: { input: 1.5, cachedInput: 0.075, output: 7.5, batchDiscount: 0.5 },
    thinkingLevels: ["LOW", "MEDIUM", "HIGH", "XHIGH"],
    offeredFor: {},
  },
} as const satisfies Record<string, ModelInfo>;

export type ModelId = keyof typeof MODELS;

export function getModel(id: string): ModelInfo {
  const model = (MODELS as Record<string, ModelInfo>)[id];
  if (!model) throw new UnknownModelError(id);
  return model;
}

export class UnknownModelError extends Error {
  constructor(id: string) {
    super(`Model "${id}" is not in the registry (packages/ai/src/models.ts).`);
    this.name = "UnknownModelError";
  }
}

/**
 * Whether a writer may pick this model for the route. Only a writer's choice is checked
 * against `offeredFor` (`RunRequest.userChoice`); evals run the model under test and
 * system calls use the route's configured model, so neither needs an entry here.
 */
export function isOffered(model: ModelInfo, route: Route): boolean {
  return model.offeredFor[route] !== undefined;
}

/** Models a writer can choose for a route. Empty until a model passes that route's eval. */
export function modelsOfferedFor(route: Route): ModelInfo[] {
  return Object.values(MODELS as Record<string, ModelInfo>).filter((m) =>
    isOffered(m, route),
  );
}
