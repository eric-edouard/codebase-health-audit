import type { z } from "zod";
import type { SelectedModel } from "../discovery/tiers";
import { runCommand } from "../static/exec";

interface LlmCallOptions {
  selected: SelectedModel;
  prompt: string;
  cwd: string;
  timeoutMs?: number;
}

interface LlmCallResult {
  ok: boolean;
  text: string;
  durationMs: number;
  error?: string;
}

function buildCliInvocation(selected: SelectedModel): { argv: string[]; useStdin: boolean } {
  const { cli, id } = selected.model;
  if (cli === "claude") {
    return {
      argv: ["claude", "-p", "--model", id, "--output-format", "text"],
      useStdin: true,
    };
  }
  if (cli === "codex") {
    return {
      argv: ["codex", "exec", "--model", id, "-"],
      useStdin: true,
    };
  }
  if (cli === "gemini") {
    return {
      argv: ["gemini", "-m", id, "-p", ""],
      useStdin: true,
    };
  }
  if (cli === "agent") {
    return {
      argv: ["agent", "--model", id, "--print"],
      useStdin: true,
    };
  }
  return {
    argv: [cli, "--model", id],
    useStdin: true,
  };
}

/** Extract the first valid JSON object/array from an LLM text response (handles markdown code fences). */
// fallow-ignore-next-line unused-export
export function extractJsonFromText(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*\n([\s\S]*?)\n```/);
  const candidate = fenced?.[1]?.trim() ?? trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error("Response did not contain valid JSON");
  }
}

/** Invoke a locally installed LLM CLI with prompt over stdin and bounded timeout. */
export async function invokeLlm(opts: LlmCallOptions): Promise<LlmCallResult> {
  const { argv, useStdin } = buildCliInvocation(opts.selected);
  const res = await runCommand(argv, {
    cwd: opts.cwd,
    stdin: useStdin ? opts.prompt : undefined,
    timeoutMs: opts.timeoutMs ?? 240_000,
  });

  if (res.timedOut) {
    return { ok: false, text: "", durationMs: res.durationMs, error: res.stderr };
  }
  if (res.exitCode !== 0 && res.stdout.trim().length === 0) {
    return {
      ok: false,
      text: "",
      durationMs: res.durationMs,
      error: res.stderr.trim().slice(0, 300) || `exit ${res.exitCode}`,
    };
  }
  return { ok: true, text: res.stdout, durationMs: res.durationMs };
}

/** Invoke an LLM CLI and validate its JSON response against a Zod schema, with 1 automatic retry. */
export async function invokeLlmJson<T>(
  opts: LlmCallOptions & {
    schema: z.ZodType<T, z.ZodTypeDef, unknown>;
    onRetry?: (attempt: number, error: string) => void;
  },
): Promise<{ ok: true; data: T; durationMs: number } | { ok: false; error: string; durationMs: number }> {
  let totalMs = 0;
  let lastError = "unknown error";

  for (let attempt = 1; attempt <= 2; attempt++) {
    const call = await invokeLlm(opts);
    totalMs += call.durationMs;
    if (!call.ok) {
      lastError = call.error ?? "LLM invocation failed";
    } else {
      try {
        const raw = extractJsonFromText(call.text);
        const parsed = opts.schema.safeParse(raw);
        if (parsed.success) {
          return { ok: true, data: parsed.data, durationMs: totalMs };
        }
        lastError = `Schema validation failed: ${parsed.error.issues[0]?.message ?? "invalid shape"}`;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
    if (attempt < 2) opts.onRetry?.(attempt + 1, lastError);
  }
  return { ok: false, error: lastError, durationMs: totalMs };
}
