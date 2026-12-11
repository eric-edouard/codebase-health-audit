type Grade = "A" | "B" | "C" | "D" | "E";

interface DiscoveredModel {
  id: string;
  cliModel?: string;
  provider: string;
  cli: string;
  tier: "top" | "middle" | "fast";
  contextWindow: number;
  defaultEffort: "low" | "medium" | "high";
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
    scorerA: { model: DiscoveredModel; effort: string };
    scorerB: { model: DiscoveredModel; effort: string };
    broad: { model: DiscoveredModel; effort: string } | null;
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

interface Quote {
  file: string;
  text: string;
  line?: number;
}

export interface MergedCriterion {
  id: string;
  area: string;
  angle: string;
  question: string;
  counted: boolean;
  grade: Grade | null;
  previous: Grade | null;
  trend: string;
  disputed: boolean;
  checks: Record<string, boolean | null>;
  failingClauses: { id: string; tier: string; ask: string }[];
  quotesByClause: Record<string, Quote[]>;
  a: { grade: Grade | null; why: string; fix: string } | null;
  b: { grade: Grade | null; why: string; fix: string } | null;
}

export interface FixPacket {
  id: string;
  area: string;
  worst: Grade;
  criteria: string[];
  failingClauses: { criterion: string; clause: string; tier: string; ask: string }[];
  quotes: (Quote & { criterion: string; clause: string })[];
  files: string[];
  callers: string[];
  verificationCommands: string[];
  projectedLift: number;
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

export interface PonytailMarker {
  file: string;
  line: number;
  note: string;
  hasTrigger: boolean;
}

interface CutCandidate {
  tag: "delete" | "yagni" | "shrink" | "native" | "stdlib" | "library";
  what: string;
  replacement: string;
  paths: string[];
  estimatedLines: number;
  estimatedDeps: number;
}

export interface BroadRead {
  headline: string;
  systemicRisks: { title: string; severity: "high" | "medium" | "low"; areas: string[]; summary: string }[];
  topPriorities: { title: string; why: string; batchId?: string | null }[];
  e2eGaps: { flow: string; gap: string; areas: string[] }[];
  cleanCuts: CutCandidate[];
  needsOwnerDecision: (CutCandidate & { writtenDecision: string })[];
  lookedAtAndKept: { subject: string; why: string }[];
  netSavings?: {
    cleanLines: number;
    cleanDeps: number;
    withDecisionsLines: number;
    withDecisionsDeps: number;
  };
  limits: string;
}

export interface RunDetail {
  runId: string;
  repo: string;
  scoreboard: {
    sha: string;
    commitUrl: string | null;
    at?: string;
    models?: { scorerA: string | null; scorerB: string | null; broad: string | null };
    areas: Record<string, { passing: number; counted: number; worst: Grade | null }>;
    criteria: MergedCriterion[];
    fixPackets: FixPacket[];
  } | null;
  staticDossier: {
    languages: string[];
    tools: { tool: string; status: string; durationMs: number; findingCount: number; reason?: string }[];
    findings: StaticFinding[];
    markers?: PonytailMarker[];
  } | null;
  graphSummary: {
    cycles: string[][];
    twoWayAreaPairs: { a: string; b: string; aToB: number; bToA: number }[];
  } | null;
  broadRead: BroadRead | null;
  broadMeta?: {
    carriedFromRunId?: string;
    carriedFromSha?: string;
    freshCount: number;
    totalCount: number;
  } | null;
  broadMarkdown: string | null;
}

export interface RunComparison {
  baseRunId: string;
  headRunId: string;
  baseSha: string;
  headSha: string;
  passingDelta: number;
  improved: { id: string; area: string; angle: string; from: Grade | null; to: Grade | null }[];
  regressed: { id: string; area: string; angle: string; from: Grade | null; to: Grade | null }[];
  unchanged: number;
}

export interface AuditEvent {
  type: string;
  at: string;
  [key: string]: unknown;
}
