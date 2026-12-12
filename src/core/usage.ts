import { z } from "zod";

export const TokenUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
  incomplete: z.literal(true).optional(),
  estimated: z.boolean().default(false),
});
export type TokenUsage = z.infer<typeof TokenUsageSchema>;

export const RunUsageSummarySchema = z.object({
  total: TokenUsageSchema,
  byModel: z.record(z.string(), TokenUsageSchema),
});
type RunUsageSummary = z.infer<typeof RunUsageSummarySchema>;

interface ModelRates {
  inputPerM: number;
  cachedPerM: number;
  cacheWritePerM: number;
  outputPerM: number;
}

const DEFAULT_RATES: ModelRates = {
  inputPerM: 3,
  cachedPerM: 0.3,
  cacheWritePerM: 3.75,
  outputPerM: 15,
};

/** Approximate list API rates ($ / 1M tokens) used when a CLI omits total_cost_usd. */
function ratesForModel(modelId: string): ModelRates {
  const m = modelId.toLowerCase();
  if (m.includes("opus")) return { inputPerM: 15, cachedPerM: 1.5, cacheWritePerM: 18.75, outputPerM: 75 };
  if (m.includes("sonnet")) return { inputPerM: 3, cachedPerM: 0.3, cacheWritePerM: 3.75, outputPerM: 15 };
  if (m.includes("haiku")) return { inputPerM: 0.8, cachedPerM: 0.08, cacheWritePerM: 1, outputPerM: 4 };
  if (/(^|[-_.])mini($|[-_.])/.test(m) || m.includes("nano") || m.includes("flash") || m.includes("lite")) {
    return { inputPerM: 0.25, cachedPerM: 0.025, cacheWritePerM: 0.25, outputPerM: 2 };
  }
  if (m.includes("gemini") && m.includes("pro")) {
    return { inputPerM: 1.25, cachedPerM: 0.31, cacheWritePerM: 1.25, outputPerM: 10 };
  }
  if (m.includes("gpt-") || m.includes("codex") || m.includes("o3") || m.includes("o4")) {
    return { inputPerM: 2, cachedPerM: 0.5, cacheWritePerM: 2, outputPerM: 8 };
  }
  if (m.includes("grok")) return { inputPerM: 3, cachedPerM: 0.75, cacheWritePerM: 3, outputPerM: 15 };
  return DEFAULT_RATES;
}

export function estimateCostUsd(
  modelId: string,
  counts: { inputTokens: number; cachedInputTokens: number; cacheWriteTokens: number; outputTokens: number },
): number {
  const r = ratesForModel(modelId);
  const usd =
    (counts.inputTokens * r.inputPerM +
      counts.cachedInputTokens * r.cachedPerM +
      counts.cacheWriteTokens * r.cacheWritePerM +
      counts.outputTokens * r.outputPerM) /
    1_000_000;
  return Math.round(usd * 100_000) / 100_000;
}

export function emptyUsage(): TokenUsage {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    estimated: false,
  };
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    costUsd: Math.round((a.costUsd + b.costUsd) * 100_000) / 100_000,
    ...(a.incomplete || b.incomplete ? { incomplete: true as const } : {}),
    estimated: a.estimated || b.estimated,
  };
}

export function summarizeRunUsage(
  entries: ReadonlyArray<{ model: string; usage: TokenUsage }>,
): RunUsageSummary | undefined {
  if (entries.length === 0) return undefined;
  let total = emptyUsage();
  const byModel: Record<string, TokenUsage> = Object.create(null);
  for (const { model, usage } of entries) {
    total = addUsage(total, usage);
    byModel[model] = addUsage(byModel[model] ?? emptyUsage(), usage);
  }
  return { total, byModel };
}
