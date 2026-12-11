import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type {
  ModelTier as CapabilityTier,
  DiscoveredModel,
  DiscoveredProvider,
  EffortLevel as ThinkingEffort,
} from "../shared/types";
import { runCommand, runPool } from "../static/exec";

export type { DiscoveredModel };

const ConfigModelSchema = z.object({
  id: z.string().min(1),
  provider: z.string().min(1),
  cli: z.string().min(1),
  tier: z.enum(["top", "middle", "fast"]).default("middle"),
  contextWindow: z.number().int().positive().default(200_000),
  defaultEffort: z.enum(["low", "medium", "high"]).default("medium"),
});

const HealthConfigSchema = z.object({
  models: z.array(ConfigModelSchema).default([]),
});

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

const T3SettingsSchema = z.object({
  providerInstances: z
    .record(
      z.string(),
      z.object({
        driver: z.string(),
        displayName: z.string().optional(),
        enabled: z.boolean().optional(),
        config: z
          .object({
            binaryPath: z.string().optional(),
            homePath: z.string().optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});

const NON_CODE_MODEL_RE = /(?:imagine|image|video|audio|whisper|tts|embed|speech|realtime)/i;

function isCodeCapableModel(id: string): boolean {
  return !NON_CODE_MODEL_RE.test(id);
}

function expandHome(pathStr: string): string {
  return pathStr.startsWith("~/") ? join(homedir(), pathStr.slice(2)) : pathStr;
}

const TOP_TIER_RE = /(?:^|[-_.])(opus|o3|astra|neon|grok-4)(?:$|[-_.])/;
const FAST_TIER_RE = /(?:^|[-_.])(haiku|mini|flash|nano|lite|luna)(?:$|[-_.])/;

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

async function readTextSafe(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

async function loadConfiguredModels(): Promise<DiscoveredModel[]> {
  const configPath =
    process.env.HEALTH_CONFIG ?? join(homedir(), ".config/codebase-health-audit/config.json");
  const raw = await readTextSafe(configPath);
  if (!raw) return [];
  try {
    const parsed = HealthConfigSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return [];
    return parsed.data.models.map((m) => ({ ...m, source: "config" as const }));
  } catch {
    return [];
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

async function probeClaudeModels(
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

async function probeCodexModels(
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

async function probeGeminiModels(): Promise<DiscoveredModel[]> {
  return probeJsonSettingsModels({
    settingsPath: join(homedir(), ".gemini/settings.json"),
    provider: "google",
    cli: "gemini",
  });
}

async function probeAntigravityModels(): Promise<DiscoveredModel[]> {
  const res = await runCommand(["agy", "models", "--json"], { timeoutMs: 5_000 });
  if (res.exitCode !== 0 || !res.stdout.trim()) return [];
  try {
    const parsed = JSON.parse(res.stdout) as { models?: Array<{ id?: string }> } | Array<{ id?: string }>;
    const list = Array.isArray(parsed) ? parsed : (parsed.models ?? []);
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

async function probeCursorModels(): Promise<DiscoveredModel[]> {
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
  return [...new Set(ids)].map((id) => ({
    id,
    provider: "cursor",
    cli: "agent",
    ...inferTier(id),
    source: "cli" as const,
  }));
}

interface ProviderSpec {
  provider: string;
  displayName: string;
  cli: string;
  probeModels: () => Promise<DiscoveredModel[]>;
}

type T3Instance = NonNullable<z.infer<typeof T3SettingsSchema>["providerInstances"]>[string];

function t3InstanceToSpec(instanceId: string, inst: T3Instance): ProviderSpec | null {
  if (inst.enabled === false) return null;
  const displayName = inst.displayName ?? instanceId;
  const rawHome = inst.config?.homePath?.trim();
  const customHome = rawHome ? expandHome(rawHome) : undefined;
  const prefix = customHome ? instanceId : undefined;

  if (inst.driver === "claudeAgent") {
    const configDir = customHome ?? join(homedir(), ".claude");
    const env = customHome ? { CLAUDE_CONFIG_DIR: customHome } : undefined;
    return {
      provider: instanceId,
      displayName,
      cli: "claude",
      probeModels: () => probeClaudeModels(configDir, instanceId, prefix, env),
    };
  }
  if (inst.driver === "codex") {
    const codexHome = customHome ?? join(homedir(), ".codex");
    const env = customHome ? { CODEX_HOME: customHome } : undefined;
    return {
      provider: instanceId,
      displayName,
      cli: "codex",
      probeModels: () => probeCodexModels(codexHome, instanceId, prefix, env),
    };
  }
  if (inst.driver === "antigravity") {
    return { provider: instanceId, displayName, cli: "agy", probeModels: probeAntigravityModels };
  }
  if (inst.driver === "cursor") {
    return { provider: instanceId, displayName, cli: "agent", probeModels: probeCursorModels };
  }
  return null;
}

async function loadT3ProviderSpecs(): Promise<ProviderSpec[] | null> {
  const raw = await readTextSafe(join(homedir(), ".t3/userdata/settings.json"));
  if (!raw) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = T3SettingsSchema.safeParse(json);
  if (!parsed.success || !parsed.data.providerInstances) return null;

  const specs = Object.entries(parsed.data.providerInstances)
    .map(([id, inst]) => t3InstanceToSpec(id, inst))
    .filter((s): s is ProviderSpec => s !== null);
  return specs.length > 0 ? specs : null;
}

const DEFAULT_PROVIDER_SPECS: readonly ProviderSpec[] = [
  {
    provider: "anthropic",
    displayName: "Anthropic (Claude)",
    cli: "claude",
    probeModels: () => probeClaudeModels(),
  },
  { provider: "openai", displayName: "OpenAI (Codex)", cli: "codex", probeModels: () => probeCodexModels() },
  {
    provider: "antigravity",
    displayName: "Antigravity (Gemini)",
    cli: "agy",
    probeModels: probeAntigravityModels,
  },
  { provider: "google", displayName: "Google (Gemini)", cli: "gemini", probeModels: probeGeminiModels },
  { provider: "cursor", displayName: "Cursor (Agent)", cli: "agent", probeModels: probeCursorModels },
];

interface DiscoveryCallbacks {
  onProviderStart?: (provider: string, cli: string) => void;
  onProviderDone?: (result: DiscoveredProvider) => void;
}

/** Probe locally installed subscription CLIs & T3 multi-account instances in parallel (read-only). */
export async function discoverLocalProviders(
  callbacks: DiscoveryCallbacks = {},
): Promise<DiscoveredProvider[]> {
  const [configured, t3Specs] = await Promise.all([loadConfiguredModels(), loadT3ProviderSpecs()]);
  const specs = t3Specs ?? DEFAULT_PROVIDER_SPECS;

  return runPool(specs, 6, async (spec): Promise<DiscoveredProvider> => {
    callbacks.onProviderStart?.(spec.provider, spec.cli);
    if (!Bun.which(spec.cli)) {
      const missing: DiscoveredProvider = {
        provider: spec.provider,
        displayName: spec.displayName,
        cli: spec.cli,
        installed: false,
        version: null,
        models: [],
      };
      callbacks.onProviderDone?.(missing);
      return missing;
    }

    const [ver, probed] = await Promise.all([
      runCommand([spec.cli, "--version"], { timeoutMs: 5_000 }),
      spec.probeModels(),
    ]);
    const version = (ver.stdout.trim() || ver.stderr.trim()).split(/\r?\n/)[0] ?? null;
    const fromConfig = configured.filter((m) => m.provider === spec.provider || m.cli === spec.cli);
    const mergedMap = new Map<string, DiscoveredModel>();
    for (const m of probed) mergedMap.set(m.id, m);
    for (const m of fromConfig) mergedMap.set(m.id, m);

    const result: DiscoveredProvider = {
      provider: spec.provider,
      displayName: spec.displayName,
      cli: spec.cli,
      installed: true,
      version,
      models: [...mergedMap.values()],
    };
    callbacks.onProviderDone?.(result);
    return result;
  });
}

export function flattenDiscoveredModels(providers: readonly DiscoveredProvider[]): DiscoveredModel[] {
  return providers.flatMap((p) => (p.installed ? p.models : []));
}
