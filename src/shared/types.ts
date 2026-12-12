import type { BroadRead } from "../core/broad-schema";
import type { AuditEvent } from "../core/events-schema";
import type { StaticDossier } from "../core/schemas";
import type { GraphSummary, RunComparison, RunListEntry, StoredScoreboard } from "../core/scoreboard-schema";

export type { AuditEvent, RunComparison, RunListEntry };

export type ModelTier = "top" | "middle" | "fast";
export type EffortLevel = "low" | "medium" | "high";

export interface DiscoveredModel {
  id: string;
  cliModel?: string;
  provider: string;
  cli: string;
  env?: Record<string, string>;
  tier: ModelTier;
  contextWindow: number;
  defaultEffort: EffortLevel;
  source: "config" | "cli" | "fallback";
}

export interface DiscoveredProvider {
  provider: string;
  displayName?: string;
  cli: string;
  installed: boolean;
  version: string | null;
  models: DiscoveredModel[];
}

export interface DiscoveryPayload {
  repo: string;
  repoSlug: string;
  hasMap: boolean;
  criteria?: { area: string; angle: string; excluded?: boolean; implicitModes?: number }[];
  areas?: string[];
  angles?: string[];
  providers: DiscoveredProvider[];
  models: DiscoveredModel[];
  recommended: {
    scorerA: { model: DiscoveredModel; effort: EffortLevel };
    scorerB: { model: DiscoveredModel; effort: EffortLevel };
    broad: { model: DiscoveredModel; effort: EffortLevel } | null;
  } | null;
}

export interface BroadMeta {
  carriedFromRunId?: string;
  carriedFromSha?: string;
  freshCount: number;
  totalCount: number;
}

export interface RunDetail {
  runId: string;
  repo: string;
  scoreboard: StoredScoreboard | null;
  staticDossier: StaticDossier | null;
  graphSummary: GraphSummary | null;
  broadRead: BroadRead | null;
  broadMeta?: BroadMeta | null;
  events?: AuditEvent[];
}
