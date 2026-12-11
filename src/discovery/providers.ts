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
}

interface DiscoveredProvider {
  provider: string;
  cli: string;
  installed: boolean;
  version: string | null;
  models: DiscoveredModel[];
}

interface ProviderProbe {
  provider: string;
  cli: string;
  versionArgs: readonly string[];
  models: Omit<DiscoveredModel, "provider" | "cli">[];
}

const KNOWN_PROBES: readonly ProviderProbe[] = [
  {
    provider: "anthropic",
    cli: "claude",
    versionArgs: ["--version"],
    models: [
      { id: "claude-opus-4-6", tier: "top", contextWindow: 1_000_000, defaultEffort: "high" },
      { id: "claude-sonnet-4-6", tier: "middle", contextWindow: 1_000_000, defaultEffort: "medium" },
      { id: "claude-haiku-4-5", tier: "fast", contextWindow: 200_000, defaultEffort: "low" },
    ],
  },
  {
    provider: "openai",
    cli: "codex",
    versionArgs: ["--version"],
    models: [
      { id: "gpt-5.4", tier: "middle", contextWindow: 400_000, defaultEffort: "medium" },
      { id: "gpt-5.4-mini", tier: "fast", contextWindow: 400_000, defaultEffort: "low" },
    ],
  },
  {
    provider: "google",
    cli: "gemini",
    versionArgs: ["--version"],
    models: [
      { id: "gemini-2.5-pro", tier: "middle", contextWindow: 1_000_000, defaultEffort: "medium" },
      { id: "gemini-2.5-flash", tier: "fast", contextWindow: 1_000_000, defaultEffort: "low" },
    ],
  },
  {
    provider: "cursor",
    cli: "agent",
    versionArgs: ["--version"],
    models: [
      { id: "grok-4.7", tier: "top", contextWindow: 500_000, defaultEffort: "high" },
      { id: "composer-2.5", tier: "middle", contextWindow: 200_000, defaultEffort: "medium" },
    ],
  },
];

/** Probe locally installed subscription CLIs in parallel (read-only, zero side effects). */
export async function discoverLocalProviders(): Promise<DiscoveredProvider[]> {
  return runPool(KNOWN_PROBES, 4, async (probe): Promise<DiscoveredProvider> => {
    const which = await runCommand(["which", probe.cli], { timeoutMs: 3_000 });
    if (which.exitCode !== 0) {
      return { provider: probe.provider, cli: probe.cli, installed: false, version: null, models: [] };
    }
    const ver = await runCommand([probe.cli, ...probe.versionArgs], { timeoutMs: 5_000 });
    const version = (ver.stdout.trim() || ver.stderr.trim()).split(/\r?\n/)[0] ?? null;
    return {
      provider: probe.provider,
      cli: probe.cli,
      installed: true,
      version,
      models: probe.models.map((m) => ({ ...m, provider: probe.provider, cli: probe.cli })),
    };
  });
}

export function flattenDiscoveredModels(providers: readonly DiscoveredProvider[]): DiscoveredModel[] {
  return providers.flatMap((p) => (p.installed ? p.models : []));
}
