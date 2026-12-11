import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type {
  ModelTier as CapabilityTier,
  DiscoveredModel,
  EffortLevel as ThinkingEffort,
} from "../shared/types";
import { runCommand } from "../static/exec";

const CodexCacheSchema = z.object({
  models: z
    .array(
      z.object({
        slug: z.string().min(1),
        visibility: z.string().optional(),
        context_window: z.number().int().positive().optional(),
      }),
    )
    .default([]),
});

const ClaudeCatalogSchema = z.object({
  catalog: z
    .object({
      config: z
        .object({
          models: z
            .array(
              z.object({
                id: z.string().min(1),
                context_window: z.number().int().positive().optional(),
              }),
            )
            .default([]),
        })
        .optional(),
    })
    .optional(),
});

const NON_CODE_MODEL_RE = /(?:imagine|image|video|audio|whisper|tts|embed|speech|realtime)/i;
const TOP_TIER_RE = /(?:^|[-_.])(opus|pro)(?:$|[-_.])/;
const FAST_TIER_RE = /(?:^|[-_.])(haiku|mini|flash|nano|lite)(?:$|[-_.])/;

function isCodeCapableModel(id: string): boolean {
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

function buildDiscoveredModel(opts: {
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

async function readLatestClaudeCatalog(
  configDir: string,
  providerKey: string,
  instancePrefix?: string,
  env?: Record<string, string>,
): Promise<DiscoveredModel[]> {
  const dir = join(configDir, "cache/model-catalog");
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  const withMtime = await Promise.all(
    files.map(async (f) => {
      const full = join(dir, f);
      const st = await stat(full).catch(() => null);
      return { full, mtimeMs: st?.mtimeMs ?? 0 };
    }),
  );
  withMtime.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const entry of withMtime.slice(0, 3)) {
    const raw = await readTextSafe(entry.full);
    if (!raw) continue;
    try {
      const parsed = ClaudeCatalogSchema.safeParse(JSON.parse(raw));
      const list = parsed.success ? (parsed.data.catalog?.config?.models ?? []) : [];
      if (list.length > 0) {
        return list
          .filter((m) => isCodeCapableModel(m.id))
          .map((m) =>
            buildDiscoveredModel({
              cliModel: m.id,
              provider: providerKey,
              cli: "claude",
              instancePrefix,
              contextWindow: m.context_window,
              env,
            }),
          );
      }
    } catch {
      // try next catalog file
    }
  }
  return [];
}

async function probeJsonSettingsModels(opts: {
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

export async function probeClaudeModels(
  configDir = join(homedir(), ".claude"),
  providerKey = "anthropic",
  instancePrefix?: string,
  env?: Record<string, string>,
): Promise<DiscoveredModel[]> {
  const fromCatalog = await readLatestClaudeCatalog(configDir, providerKey, instancePrefix, env);
  if (fromCatalog.length > 0) return fromCatalog;
  return probeJsonSettingsModels({
    settingsPath: join(configDir, "settings.json"),
    provider: providerKey,
    cli: "claude",
    envVar: instancePrefix ? undefined : "ANTHROPIC_MODEL",
    instancePrefix,
    env,
  });
}

export async function probeCodexModels(
  codexHome = join(homedir(), ".codex"),
  providerKey = "openai",
  instancePrefix?: string,
  env?: Record<string, string>,
): Promise<DiscoveredModel[]> {
  const cacheRaw = await readTextSafe(join(codexHome, "models_cache.json"));
  if (cacheRaw) {
    try {
      const parsed = CodexCacheSchema.safeParse(JSON.parse(cacheRaw));
      if (parsed.success) {
        const listed = parsed.data.models.filter(
          (m) => m.visibility === "list" && isCodeCapableModel(m.slug),
        );
        if (listed.length > 0) {
          return listed.map((m) =>
            buildDiscoveredModel({
              cliModel: m.slug,
              provider: providerKey,
              cli: "codex",
              instancePrefix,
              contextWindow: m.context_window,
              env,
            }),
          );
        }
      }
    } catch {
      // fall through to config.toml
    }
  }

  const found = new Set<string>();
  const toml = await readTextSafe(join(codexHome, "config.toml"));
  const match = toml?.match(/^\s*model\s*=\s*"([^"]+)"/m);
  if (match?.[1]) found.add(match[1]);
  return [...found].map((cliModel) =>
    buildDiscoveredModel({ cliModel, provider: providerKey, cli: "codex", instancePrefix, env }),
  );
}

export async function probeGeminiModels(): Promise<DiscoveredModel[]> {
  return probeJsonSettingsModels({
    settingsPath: join(homedir(), ".gemini/settings.json"),
    provider: "google",
    cli: "gemini",
  });
}

const AgyModelsSchema = z.union([
  z.array(z.object({ id: z.string().min(1).optional() })),
  z.object({ models: z.array(z.object({ id: z.string().min(1).optional() })).default([]) }),
]);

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
