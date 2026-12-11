export type Grade = "A" | "B" | "C" | "D" | "E";
type Tier = "D" | "C" | "B" | "A";
export type ModelTier = "top" | "middle" | "fast";
export type EffortLevel = "low" | "medium" | "high";
type CutTag = "delete" | "yagni" | "shrink" | "native" | "stdlib" | "library";

interface Quote {
  file: string;
  text: string;
  line?: number;
}

export interface StaticFinding {
  tool: string;
  rule: string;
  angle: string;
  file: string;
  line: number;
  severity: "error" | "warning" | "info";
  message: string;
}

interface StaticToolRun {
  tool: string;
  status: "done" | "skipped" | "failed";
  durationMs: number;
  findingCount: number;
  reason?: string;
}

export interface PonytailMarker {
  file: string;
  line: number;
  note: string;
  hasTrigger: boolean;
}

interface StaticDossier {
  generatedAt: string;
  languages: string[];
  tools: StaticToolRun[];
  findings: StaticFinding[];
  markers: PonytailMarker[];
}

interface CutCandidate {
  tag: CutTag;
  what: string;
  replacement: string;
  paths: string[];
  estimatedLines: number;
  estimatedDeps: number;
}

interface OwnerDecisionCut extends CutCandidate {
  writtenDecision: string;
}

interface NetSavings {
  cleanLines: number;
  cleanDeps: number;
  withDecisionsLines: number;
  withDecisionsDeps: number;
}

export interface BroadRead {
  headline: string;
  systemicRisks: { title: string; severity: "high" | "medium" | "low"; areas: string[]; summary: string }[];
  topPriorities: { title: string; why: string; batchId?: string | null }[];
  e2eGaps: { flow: string; gap: string; areas: string[] }[];
  cleanCuts: CutCandidate[];
  needsOwnerDecision: OwnerDecisionCut[];
  lookedAtAndKept: { subject: string; why: string }[];
  netSavings: NetSavings;
  limits: string;
}

export interface FixPacket {
  id: string;
  area: string;
  worst: Grade;
  criteria: string[];
  failingClauses: { criterion: string; clause: string; tier: Tier; ask: string }[];
  quotes: (Quote & { criterion: string; clause: string })[];
  files: string[];
  callers: string[];
  verificationCommands: string[];
  projectedLift: number;
}

export interface SlotResult {
  grade: Grade | null;
  answers: Record<string, boolean | null>;
  quotesByClause: Record<string, Quote[]>;
  why: string;
  fix: string;
}

export interface MergedCriterion {
  id: string;
  area: string;
  angle: string;
  question: string;
  hash: string;
  counted: boolean;
  grade: Grade | null;
  previous: Grade | null;
  trend: "new" | "same" | "better" | "worse" | "carried";
  disputed: boolean;
  single: boolean;
  checks: Record<string, boolean | null>;
  failingClauses: { id: string; tier: Tier; ask: string }[];
  quotesByClause: Record<string, Quote[]>;
  defects: {
    criterion: string;
    harm: string;
    file: string;
    text: string;
    slot: "a" | "b";
    confirmed: boolean;
  }[];
  a: SlotResult | null;
  b: SlotResult | null;
}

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
