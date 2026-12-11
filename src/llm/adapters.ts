import type { z } from "zod";
import type { SelectedModel } from "../discovery/tiers";
import { runCommand } from "../static/exec";
import { extractJsonFromText } from "../static/parsers";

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
  const { cli } = selected.model;
  const id = selected.model.cliModel ?? selected.model.id;
  if (cli === "claude") {
    return {
      argv: ["claude", "-p", "--model", id, "--output-format", "text"],
      useStdin: true,
    };
  }
  if (cli === "agy") {
    return {
      argv: ["agy", "-p", "--model", id, "--output-format", "text"],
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

/** Invoke a locally installed LLM CLI with prompt over stdin and bounded timeout. */
async function invokeLlm(opts: LlmCallOptions): Promise<LlmCallResult> {
  const { argv, useStdin } = buildCliInvocation(opts.selected);
  const res = await runCommand(argv, {
    cwd: opts.cwd,
    env: opts.selected.model.env,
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

function parseLlmJson<T>(
  text: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
): { ok: true; data: T } | { ok: false; error: string } {
  try {
    const parsed = schema.safeParse(extractJsonFromText(text));
    if (parsed.success) return { ok: true, data: parsed.data };
    const issue = parsed.error.issues[0];
    const path = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
    return { ok: false, error: `Schema validation failed: ${path}${issue?.message ?? "invalid shape"}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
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
      const parsed = parseLlmJson(call.text, opts.schema);
      if (parsed.ok) return { ok: true, data: parsed.data, durationMs: totalMs };
      lastError = parsed.error;
    }
    if (attempt < 2) opts.onRetry?.(attempt + 1, lastError);
  }
  return { ok: false, error: lastError, durationMs: totalMs };
}
