import type {
  BroadRead,
  FixPacket,
  Grade,
  MergedCriterion,
  PonytailMarker,
  SlotResult,
  StaticDossier,
  StaticFinding,
} from "../core/schemas";

export type { BroadRead, FixPacket, Grade, MergedCriterion, PonytailMarker, SlotResult, StaticFinding };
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

export interface RunListEntry {
  runId: string;
  repo: string;
  at: string;
  sha: string;
  commitUrl: string | null;
  models?: { scorerA: string | null; scorerB: string | null; broad: string | null };
  passing: number;
  counted: number;
  fixPacketCount: number;
  areas: Record<string, { passing: number; counted: number; worst: Grade | null }>;
  scoredScope?: { areas: string[]; angles: string[] };
  nonAScope?: { areas: string[]; angles: string[] };
}

export interface BroadMeta {
  carriedFromRunId?: string;
  carriedFromSha?: string;
  freshCount: number;
  totalCount: number;
}

export interface StoredScoreboard {
  runId?: string;
  repo?: string;
  sha: string;
  commitUrl: string | null;
  at?: string;
  models?: { scorerA: string | null; scorerB: string | null; broad: string | null };
  areas: Record<string, { passing: number; counted: number; worst: Grade | null }>;
  criteria: MergedCriterion[];
  fixPackets: FixPacket[];
}

export interface RunDetail {
  runId: string;
  repo: string;
  scoreboard: StoredScoreboard | null;
  staticDossier: StaticDossier | null;
  graphSummary: {
    cycles: string[][];
    twoWayAreaPairs: { a: string; b: string; aToB: number; bToA: number }[];
    callersByFile?: Record<string, string[]>;
  } | null;
  broadRead: BroadRead | null;
  broadMeta?: BroadMeta | null;
  events?: AuditEventPayload[];
}

export interface RunComparison {
  baseRunId: string;
  headRunId: string;
  baseSha: string;
  headSha: string;
  baseCommitUrl?: string | null;
  headCommitUrl?: string | null;
  passingDelta: number;
  improved: { id: string; area: string; angle: string; from: Grade | null; to: Grade | null }[];
  regressed: { id: string; area: string; angle: string; from: Grade | null; to: Grade | null }[];
  unchanged: number;
}

export interface AuditEventPayload {
  type: string;
  at: string;
  [key: string]: unknown;
}
