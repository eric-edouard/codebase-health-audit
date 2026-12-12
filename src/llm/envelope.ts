import { z } from "zod";
import { addUsage, emptyUsage, estimateCostUsd, type TokenUsage } from "../core/usage";
import { parseAgy } from "./agy";

const JsonEnvelopeSchema = z
  .object({
    result: z.string().optional(),
    response: z.string().optional(),
    total_cost_usd: z.number().nonnegative().optional(),
    usage: z
      .object({
        input_tokens: z.number().int().nonnegative().optional(),
        cached_input_tokens: z.number().int().nonnegative().optional(),
        cache_read_input_tokens: z.number().int().nonnegative().optional(),
        cache_creation_input_tokens: z.number().int().nonnegative().optional(),
        output_tokens: z.number().int().nonnegative().optional(),
      })
      .optional(),
  })
  // gemini -o json names the reply `response`
  .transform(({ response, ...env }) => ({ ...env, result: env.result ?? response }));

const CodexItemEventSchema = z.object({
  type: z.literal("item.completed"),
  item: z.object({
    type: z.string(),
    text: z.string().optional(),
  }),
});

const CodexTurnDoneSchema = z.object({
  type: z.literal("turn.completed"),
  usage: z.object({
    input_tokens: z.number().int().nonnegative().default(0),
    cached_input_tokens: z.number().int().nonnegative().default(0),
    cache_write_input_tokens: z.number().int().nonnegative().default(0),
    output_tokens: z.number().int().nonnegative().default(0),
  }),
});

function fallbackEstimatedUsage(modelId: string, prompt: string, output: string): TokenUsage {
  const inputTokens = Math.max(1, Math.ceil(prompt.length / 4));
  const outputTokens = Math.max(1, Math.ceil(output.length / 4));
  return {
    inputTokens,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens,
    costUsd: estimateCostUsd(modelId, {
      inputTokens,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens,
    }),
    estimated: true,
  };
}

const CodexEventSchema = z.object({
  type: z.enum([
    "thread.started",
    "turn.started",
    "turn.completed",
    "item.started",
    "item.updated",
    "item.completed",
  ]),
  item: z
    .object({ type: z.enum(["agent_message", "reasoning", "error"]), message: z.string().optional() })
    .optional(),
});

function allowedCodexEvent(parsed: unknown) {
  const event = CodexEventSchema.safeParse(parsed);
  if (!event.success) return false;
  const { type, item } = event.data;
  if (type.startsWith("item.") !== !!item) return false;
  if (type === "turn.completed") return CodexTurnDoneSchema.safeParse(parsed).success;
  if (item?.type === "error")
    return (
      type === "item.completed" &&
      !!item.message?.startsWith("Code Mode is unavailable because code-mode host is disabled.")
    );
  return true;
}

function parseCodexJsonl(raw: string, modelId: string): { text: string; usage: TokenUsage } {
  const messages: string[] = [];
  let usage = emptyUsage();
  let sawUsage = false;
  let rejected = false;

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      rejected = true;
      continue;
    }
    if (!allowedCodexEvent(parsed)) rejected = true;
    const item = CodexItemEventSchema.safeParse(parsed);
    if (item.success && item.data.item.type === "agent_message" && item.data.item.text) {
      messages.push(item.data.item.text);
      continue;
    }
    const turn = CodexTurnDoneSchema.safeParse(parsed);
    if (turn.success) {
      const u = turn.data.usage;
      const uncached = Math.max(0, u.input_tokens - u.cached_input_tokens);
      const turnUsage: TokenUsage = {
        inputTokens: uncached,
        cachedInputTokens: u.cached_input_tokens,
        cacheWriteTokens: u.cache_write_input_tokens,
        outputTokens: u.output_tokens,
        costUsd: estimateCostUsd(modelId, {
          inputTokens: uncached,
          cachedInputTokens: u.cached_input_tokens,
          cacheWriteTokens: u.cache_write_input_tokens,
          outputTokens: u.output_tokens,
        }),
        estimated: true, // codex reports tokens, not cost
      };
      usage = addUsage(usage, turnUsage);
      sawUsage = true;
    }
  }

  if (rejected || !sawUsage) return { text: "", usage: { ...usage, incomplete: true } };
  return { text: messages.join("\n"), usage };
}

/** Extract assistant text and normalized token/cost usage from a CLI JSON or JSONL envelope. */
export function parseCliEnvelope(
  cli: string,
  rawStdout: string,
  prompt: string,
  modelId: string,
): { text: string; usage: TokenUsage } {
  if (cli === "agy") return parseAgy(rawStdout, modelId, prompt);
  if (cli === "codex") {
    const parsed = parseCodexJsonl(rawStdout, modelId);
    if (
      parsed.usage.incomplete ||
      parsed.usage.inputTokens + parsed.usage.cachedInputTokens + parsed.usage.outputTokens > 0
    )
      return parsed;
    return { text: parsed.text, usage: fallbackEstimatedUsage(modelId, prompt, parsed.text) };
  }

  try {
    const env = JsonEnvelopeSchema.safeParse(JSON.parse(rawStdout));
    if (env.success && typeof env.data.result === "string") {
      const u = env.data.usage;
      if (u) {
        const inputTokens = u.input_tokens ?? 0;
        const cachedInputTokens = u.cache_read_input_tokens ?? u.cached_input_tokens ?? 0;
        const cacheWriteTokens = u.cache_creation_input_tokens ?? 0;
        const outputTokens = u.output_tokens ?? 0;
        const costUsd =
          env.data.total_cost_usd ??
          estimateCostUsd(modelId, { inputTokens, cachedInputTokens, cacheWriteTokens, outputTokens });
        return {
          text: env.data.result,
          usage: {
            inputTokens,
            cachedInputTokens,
            cacheWriteTokens,
            outputTokens,
            costUsd: Math.round(costUsd * 100_000) / 100_000,
            estimated: env.data.total_cost_usd === undefined,
          },
        };
      }
      return { text: env.data.result, usage: fallbackEstimatedUsage(modelId, prompt, env.data.result) };
    }
  } catch {
    // plain text fallback
  }

  return { text: rawStdout, usage: fallbackEstimatedUsage(modelId, prompt, rawStdout) };
}
