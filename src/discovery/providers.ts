import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { runCommand, runPool } from "../static/exec";

type CapabilityTier = "top" | "middle" | "fast";
export type ThinkingEffort = "low" | "medium" | "high";

export interface DiscoveredModel {
  id: string;
  provider: string;
  cli: string;
  tier: CapabilityTier;
  contextWindow: number;
  defaultEffort: ThinkingEffort;
  source: "config" | "cli" | "fallback";
}

interface DiscoveredProvider {
  provider: string;
  cli: string;
  installed: boolean;
  version: string | null;
  models: DiscoveredModel[];
}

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

function inferTier(id: string): {
  tier: CapabilityTier;
  contextWindow: number;
  defaultEffort: ThinkingEffort;
} {
  const lower = id.toLowerCase();
  if (lower.includes("opus") || lower.includes("o3") || lower.includes("grok-4")) {
    return {
      tier: "top",
      contextWindow: lower.includes("claude") ? 1_000_000 : 400_000,
      defaultEffort: "high",
    };
  }
  if (
    lower.includes("haiku") ||
    lower.includes("mini") ||
    lower.includes("flash") ||
    lower.includes("nano")
  ) {
    return {
      tier: "fast",
      contextWindow: lower.includes("gemini") ? 1_000_000 : 200_000,
      defaultEffort: "low",
    };
  }
  return {
    tier: "middle",
    contextWindow: lower.includes("claude") || lower.includes("gemini") ? 1_000_000 : 400_000,
    defaultEffort: "medium",
  };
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

async function probeJsonSettingsModels(opts: {
  settingsPath: string;
  provider: string;
  cli: string;
  envVar?: string;
  fallback: DiscoveredModel[];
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
  if (found.size === 0) return opts.fallback;
  return [...found].map((id) => ({
    id,
    provider: opts.provider,
    cli: opts.cli,
    ...inferTier(id),
    source: "cli" as const,
  }));
}

async function probeClaudeModels(): Promise<DiscoveredModel[]> {
  return probeJsonSettingsModels({
    settingsPath: join(homedir(), ".claude/settings.json"),
    provider: "anthropic",
    cli: "claude",
    envVar: "ANTHROPIC_MODEL",
    fallback: [
      {
        id: "claude-opus-4-6",
        provider: "anthropic",
        cli: "claude",
        tier: "top",
        contextWindow: 1_000_000,
        defaultEffort: "high",
        source: "fallback",
      },
      {
        id: "claude-sonnet-4-6",
        provider: "anthropic",
        cli: "claude",
        tier: "middle",
        contextWindow: 1_000_000,
        defaultEffort: "medium",
        source: "fallback",
      },
      {
        id: "claude-haiku-4-5",
        provider: "anthropic",
        cli: "claude",
        tier: "fast",
        contextWindow: 200_000,
        defaultEffort: "low",
        source: "fallback",
      },
    ],
  });
}

async function probeCodexModels(): Promise<DiscoveredModel[]> {
  const found = new Set<string>();
  const toml = await readTextSafe(join(homedir(), ".codex/config.toml"));
  const match = toml?.match(/^\s*model\s*=\s*"([^"]+)"/m);
  if (match?.[1]) found.add(match[1]);
  if (found.size === 0) {
    return [
      {
        id: "gpt-5.4",
        provider: "openai",
        cli: "codex",
        tier: "middle",
        contextWindow: 400_000,
        defaultEffort: "medium",
        source: "fallback",
      },
      {
        id: "gpt-5.4-mini",
        provider: "openai",
        cli: "codex",
        tier: "fast",
        contextWindow: 400_000,
        defaultEffort: "low",
        source: "fallback",
      },
    ];
  }
  return [...found].map((id) => ({
    id,
    provider: "openai",
    cli: "codex",
    ...inferTier(id),
    source: "cli" as const,
  }));
}

async function probeGeminiModels(): Promise<DiscoveredModel[]> {
  return probeJsonSettingsModels({
    settingsPath: join(homedir(), ".gemini/settings.json"),
    provider: "google",
    cli: "gemini",
    fallback: [
      {
        id: "gemini-2.5-pro",
        provider: "google",
        cli: "gemini",
        tier: "middle",
        contextWindow: 1_000_000,
        defaultEffort: "medium",
        source: "fallback",
      },
      {
        id: "gemini-2.5-flash",
        provider: "google",
        cli: "gemini",
        tier: "fast",
        contextWindow: 1_000_000,
        defaultEffort: "low",
        source: "fallback",
      },
    ],
  });
}

async function probeCursorModels(): Promise<DiscoveredModel[]> {
  const res = await runCommand(["agent", "models"], { timeoutMs: 5_000 });
  const ids: string[] = [];
  if (res.exitCode === 0) {
    let inList = false;
    for (const line of res.stdout.split(/\r?\n/)) {
      const def = line.match(/^Default model:\s*([a-z0-9][a-z0-9._-]+)\s*$/i);
      if (def?.[1]) ids.push(def[1]);
      if (/^Available models:/i.test(line.trim())) {
        inList = true;
        continue;
      }
      if (!inList) continue;
      const m = line.match(/^\s*[-*]?\s*([a-z0-9][a-z0-9._-]*[-.][a-z0-9._-]*)\b/);
      if (m?.[1]) ids.push(m[1]);
    }
  }
  if (ids.length === 0) {
    return [
      {
        id: "grok-4.7",
        provider: "cursor",
        cli: "agent",
        tier: "top",
        contextWindow: 500_000,
        defaultEffort: "high",
        source: "fallback",
      },
      {
        id: "composer-2.5",
        provider: "cursor",
        cli: "agent",
        tier: "middle",
        contextWindow: 200_000,
        defaultEffort: "medium",
        source: "fallback",
      },
    ];
  }
  return [...new Set(ids)]
    .slice(0, 12)
    .map((id) => ({ id, provider: "cursor", cli: "agent", ...inferTier(id), source: "cli" as const }));
}

interface ProviderSpec {
  provider: string;
  cli: string;
  probeModels: () => Promise<DiscoveredModel[]>;
}

const PROVIDER_SPECS: readonly ProviderSpec[] = [
  { provider: "anthropic", cli: "claude", probeModels: probeClaudeModels },
  { provider: "openai", cli: "codex", probeModels: probeCodexModels },
  { provider: "google", cli: "gemini", probeModels: probeGeminiModels },
  { provider: "cursor", cli: "agent", probeModels: probeCursorModels },
];

interface DiscoveryCallbacks {
  onProviderStart?: (provider: string, cli: string) => void;
  onProviderDone?: (result: DiscoveredProvider) => void;
}

/** Probe locally installed subscription CLIs & configs in parallel (read-only, zero side effects). */
export async function discoverLocalProviders(
  callbacks: DiscoveryCallbacks = {},
): Promise<DiscoveredProvider[]> {
  const configured = await loadConfiguredModels();

  return runPool(PROVIDER_SPECS, 4, async (spec): Promise<DiscoveredProvider> => {
    callbacks.onProviderStart?.(spec.provider, spec.cli);
    if (!Bun.which(spec.cli)) {
      const missing: DiscoveredProvider = {
        provider: spec.provider,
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
