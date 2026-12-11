import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type {
  ModelTier as CapabilityTier,
  DiscoveredModel,
  EffortLevel as ThinkingEffort,
} from "../shared/types";
import { runCommand } from "../static/exec";

const NON_CODE_MODEL_RE = /(?:imagine|image|video|audio|whisper|tts|embed|speech|realtime)/i;
const TOP_TIER_RE = /(?:^|[-_.])(opus|pro)(?:$|[-_.])/;
const FAST_TIER_RE = /(?:^|[-_.])(haiku|mini|flash|nano|lite)(?:$|[-_.])/;

const AgyModelsSchema = z.union([
  z.array(z.object({ id: z.string().min(1).optional() })),
  z.object({ models: z.array(z.object({ id: z.string().min(1).optional() })).default([]) }),
]);

export function isCodeCapableModel(id: string): boolean {
  return !NON_CODE_MODEL_RE.test(id);
}

function inferTier(id: string): {
  tier: CapabilityTier;
  contextWindow: number;
  defaultEffort: ThinkingEffort;
} {
  const lower = id.toLowerCase();
  const largeCtx = lower.includes("claude") || lower.includes("gemini");
  if (TOP_TIER_RE.test(lower)) {
    return { tier: "top", contextWindow: largeCtx ? 1_000_000 : 400_000, defaultEffort: "high" };
  }
  if (FAST_TIER_RE.test(lower)) {
    return { tier: "fast", contextWindow: largeCtx ? 1_000_000 : 200_000, defaultEffort: "low" };
  }
  return { tier: "middle", contextWindow: largeCtx ? 1_000_000 : 400_000, defaultEffort: "medium" };
}

export async function readTextSafe(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

export function buildDiscoveredModel(opts: {
  cliModel: string;
  provider: string;
  cli: string;
  instancePrefix?: string;
  contextWindow?: number;
  env?: Record<string, string>;
}): DiscoveredModel {
  return {
    id: opts.instancePrefix ? `${opts.instancePrefix}::${opts.cliModel}` : opts.cliModel,
    cliModel: opts.cliModel,
    provider: opts.provider,
    cli: opts.cli,
    ...inferTier(opts.cliModel),
    ...(opts.contextWindow ? { contextWindow: opts.contextWindow } : {}),
    source: "cli" as const,
    ...(opts.env ? { env: opts.env } : {}),
  };
}

export async function probeJsonSettingsModels(opts: {
  settingsPath: string;
  provider: string;
  cli: string;
  envVar?: string;
  instancePrefix?: string;
  env?: Record<string, string>;
}): Promise<DiscoveredModel[]> {
  const found = new Set<string>();
  const settingsRaw = await readTextSafe(opts.settingsPath);
  if (settingsRaw) {
    try {
      const json = JSON.parse(settingsRaw) as { model?: unknown };
      if (typeof json.model === "string" && json.model.trim()) found.add(json.model.trim());
    } catch {
      // ignore malformed user settings
    }
  }
  const envVal = opts.envVar ? process.env[opts.envVar] : undefined;
  if (envVal?.trim()) found.add(envVal.trim());
  return [...found].map((cliModel) =>
    buildDiscoveredModel({
      cliModel,
      provider: opts.provider,
      cli: opts.cli,
      instancePrefix: opts.instancePrefix,
      env: opts.env,
    }),
  );
}

export async function probeGeminiModels(): Promise<DiscoveredModel[]> {
  return probeJsonSettingsModels({
    settingsPath: join(homedir(), ".gemini/settings.json"),
    provider: "google",
    cli: "gemini",
  });
}

export async function probeAntigravityModels(): Promise<DiscoveredModel[]> {
  const res = await runCommand(["agy", "models", "--json"], { timeoutMs: 5_000 });
  if (res.exitCode !== 0 || !res.stdout.trim()) return [];
  try {
    const parsed = AgyModelsSchema.safeParse(JSON.parse(res.stdout));
    if (!parsed.success) return [];
    const list = Array.isArray(parsed.data) ? parsed.data : parsed.data.models;
    const ids = list
      .map((m) => m.id)
      .filter((id): id is string => typeof id === "string" && isCodeCapableModel(id));
    return [...new Set(ids)].map((id) =>
      buildDiscoveredModel({ cliModel: id, provider: "antigravity", cli: "agy" }),
    );
  } catch {
    return [];
  }
}

export async function probeCursorModels(): Promise<DiscoveredModel[]> {
  const res = await runCommand(["agent", "models"], { timeoutMs: 5_000 });
  const ids: string[] = [];
  if (res.exitCode === 0) {
    let inList = false;
    for (const line of res.stdout.split(/\r?\n/)) {
      const def = line.match(/^Default model:\s*([a-z0-9][a-z0-9._-]+)\s*$/i);
      if (def?.[1] && isCodeCapableModel(def[1])) ids.push(def[1]);
      if (/^Available models:/i.test(line.trim())) {
        inList = true;
        continue;
      }
      if (!inList) continue;
      const m = line.match(/^\s*[-*]?\s*([a-z0-9][a-z0-9._-]*[-.][a-z0-9._-]*)\b/);
      if (m?.[1] && isCodeCapableModel(m[1])) ids.push(m[1]);
    }
  }
  return [...new Set(ids)].map((cliModel) =>
    buildDiscoveredModel({ cliModel, provider: "cursor", cli: "agent" }),
  );
}
