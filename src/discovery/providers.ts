import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { DiscoveredModel, DiscoveredProvider } from "../shared/types";
import { runCommand, runPool } from "../static/exec";
import { probeAntigravityModels, probeCursorModels, probeGeminiModels, readTextSafe } from "./probes";
import { probeClaudeModels, probeCodexModels } from "./probes-cache";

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

function expandHome(pathStr: string): string {
  return pathStr.startsWith("~/") ? join(homedir(), pathStr.slice(2)) : pathStr;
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
      spec.probeModels().catch(() => [] as DiscoveredModel[]),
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
