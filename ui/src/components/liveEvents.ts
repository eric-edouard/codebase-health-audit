import type { TokenUsage } from "../../../src/core/usage";
import type { AuditEvent } from "../../../src/shared/types";
import type { CellLive, JobLive } from "./LiveCellModal";

function mergeUsage(prev: TokenUsage | null, next: TokenUsage): TokenUsage {
  if (!prev) return next;
  return {
    inputTokens: prev.inputTokens + next.inputTokens,
    cachedInputTokens: prev.cachedInputTokens + next.cachedInputTokens,
    cacheWriteTokens: prev.cacheWriteTokens + next.cacheWriteTokens,
    outputTokens: prev.outputTokens + next.outputTokens,
    costUsd: Math.round((prev.costUsd + next.costUsd) * 100_000) / 100_000,
    estimated: prev.estimated || next.estimated,
  };
}

interface ToolState {
  tool: string;
  status: "running" | "done" | "skipped" | "failed";
  findingCount?: number;
  durationMs?: number;
  sampleFindings?: string[];
  reason?: string;
}

interface RunEstimates {
  scorerByKey: Record<string, number>;
  broadMs?: number;
  totalMs?: number;
}

interface LiveGraphStats {
  fileCount: number;
  edgeCount: number;
  cycleCount: number;
}

interface LiveModelsInfo {
  scorerA?: string | null;
  scorerB?: string | null;
  broad?: string | null;
}

export function splitModelId(raw: string | null | undefined): { name: string; account?: string } {
  if (!raw) return { name: "None" };
  const sep = raw.indexOf("::");
  if (sep < 0) return { name: raw };
  return { account: raw.slice(0, sep), name: raw.slice(sep + 2) };
}

export function scorerLabel(slot: "A" | "B", model: string | null | undefined): string {
  return model ? `${slot} · ${splitModelId(model).name}` : `Scorer ${slot}`;
}

type ScorerModels = { scorerA?: string | null; scorerB?: string | null } | null;

/** An area is scored once every expected scorer call (chunks × configured slots) has finished. */
export function isAreaScoringDone(
  areaJobs: JobLive[],
  expectedChunks: number,
  models: ScorerModels,
): boolean {
  const scorerJobs = areaJobs.filter((j) => j.kind === "scorer");
  const slots = models?.scorerA && models?.scorerB ? 2 : 1;
  return (
    scorerJobs.length > 0 &&
    scorerJobs.length >= expectedChunks * slots &&
    scorerJobs.every((j) => j.status === "done" || j.status === "failed")
  );
}

interface LiveStreamState {
  resolvedRunId: string | null;
  phase: string;
  phaseDetail: string;
  areas: string[];
  models: LiveModelsInfo | null;
  graphStats: LiveGraphStats | null;
  totalChunks: number;
  chunksByArea: Record<string, number>;
  tools: Record<string, ToolState>;
  cells: Record<string, CellLive>;
  jobs: Record<string, JobLive>;
  estimates: RunEstimates | null;
  startedAtMs: number | null;
  usage: TokenUsage | null;
  doneSummary: string | null;
  runError: string | null;
  eventLog: AuditEvent[];
  terminal: "done" | "failed" | null;
}

export function initialLiveState(): LiveStreamState {
  return {
    resolvedRunId: null,
    phase: "starting",
    phaseDetail: "Preparing isolated git snapshot…",
    areas: [],
    models: null,
    graphStats: null,
    totalChunks: 0,
    chunksByArea: {},
    tools: {},
    cells: {},
    jobs: {},
    estimates: null,
    startedAtMs: null,
    usage: null,
    doneSummary: null,
    runError: null,
    eventLog: [],
    terminal: null,
  };
}

function eventTimeMs(ev: AuditEvent): number {
  const t = Date.parse(ev.at);
  return Number.isFinite(t) ? t : Date.now();
}

function updateScorerJob(
  jobs: Record<string, JobLive>,
  ev: Extract<AuditEvent, { type: "scorer.started" | "scorer.retry" | "scorer.done" }>,
  est: RunEstimates | null,
): JobLive {
  if (ev.type === "scorer.started") {
    return {
      key: ev.key,
      kind: "scorer",
      area: ev.area,
      slot: ev.slot,
      model: ev.model,
      status: "running",
      detail: `${ev.fileCount ?? "?"} files · ~${Math.round((ev.tokens ?? 0) / 1000)}k tok`,
      startedAtMs: eventTimeMs(ev),
      expectedMs: est?.scorerByKey[ev.key] ?? 45_000,
    };
  }
  const base = jobs[ev.key] ?? { key: ev.key, kind: "scorer" as const, model: "" };
  if (ev.type === "scorer.retry") {
    return { ...base, status: "retrying", detail: `Retry #${ev.attempt}: ${ev.error}` };
  }
  return {
    ...base,
    status: ev.ok ? "done" : "failed",
    usage: ev.usage ?? ("usage" in base ? base.usage : undefined),
    detail: ev.ok
      ? `${ev.gradeCount ?? 0} criteria in ${(ev.durationMs / 1000).toFixed(1)}s`
      : (ev.error ?? "failed"),
  };
}

function updateJobFromEvent(
  jobs: Record<string, JobLive>,
  ev: AuditEvent,
  est: RunEstimates | null,
): JobLive | null {
  if (ev.type === "scorer.started" || ev.type === "scorer.retry" || ev.type === "scorer.done") {
    return updateScorerJob(jobs, ev, est);
  }
  switch (ev.type) {
    case "checker.started":
      return {
        key: ev.key,
        kind: "checker",
        model: ev.model,
        status: "running",
        detail: `Checking ${ev.claimCount} disputed claim(s)`,
        startedAtMs: eventTimeMs(ev),
        expectedMs: 25_000,
      };
    case "checker.done":
      return {
        ...(jobs[ev.key] ?? { key: ev.key, kind: "checker", model: "" }),
        status: "done",
        usage: ev.usage,
        detail: `${ev.confirmed} confirmed · ${ev.refuted} refuted · ${ev.unruled} unruled`,
      };
    case "broad.started":
      return {
        key: "broad",
        kind: "broad",
        model: ev.model,
        status: "running",
        detail: "Synthesizing executive Broad Read…",
        startedAtMs: eventTimeMs(ev),
        expectedMs: est?.broadMs ?? 60_000,
      };
    case "broad.done":
      return {
        ...(jobs.broad ?? { key: "broad", kind: "broad", model: "" }),
        status: ev.ok ? "done" : "failed",
        usage: ev.usage,
        detail: ev.ok ? `Completed in ${(ev.durationMs / 1000).toFixed(1)}s` : (ev.error ?? "failed"),
      };
    default:
      return null;
  }
}

function updateToolFromEvent(ev: AuditEvent): ToolState | null {
  if (ev.type === "static.tool.started") return { tool: ev.tool, status: "running" };
  if (ev.type === "static.tool.done") {
    return {
      tool: ev.tool,
      status: ev.status,
      findingCount: ev.findingCount,
      durationMs: ev.durationMs,
      sampleFindings: ev.sampleFindings ?? [],
      reason: ev.reason,
    };
  }
  return null;
}

export function applyLiveEvent(state: LiveStreamState, ev: AuditEvent): LiveStreamState {
  const eventLog = [...state.eventLog.slice(-80), ev];
  if (ev.type === "run.started") {
    return {
      ...state,
      resolvedRunId: ev.runId,
      areas: ev.areas,
      models: ev.models ?? state.models,
      estimates: ev.estimates ?? state.estimates,
      startedAtMs: eventTimeMs(ev),
      eventLog,
    };
  }
  const jobUpdate = updateJobFromEvent(state.jobs, ev, state.estimates);
  if (jobUpdate) {
    const nextUsage =
      (ev.type === "scorer.done" || ev.type === "checker.done" || ev.type === "broad.done") && ev.usage
        ? mergeUsage(state.usage, ev.usage)
        : state.usage;
    return { ...state, jobs: { ...state.jobs, [jobUpdate.key]: jobUpdate }, usage: nextUsage, eventLog };
  }
  const toolUpdate = updateToolFromEvent(ev);
  if (toolUpdate) {
    return { ...state, tools: { ...state.tools, [toolUpdate.tool]: toolUpdate }, eventLog };
  }
  switch (ev.type) {
    case "phase.changed":
      return { ...state, phase: ev.phase, phaseDetail: ev.detail, eventLog };
    case "graph.done":
      return {
        ...state,
        graphStats: {
          fileCount: ev.fileCount,
          edgeCount: ev.edgeCount,
          cycleCount: ev.cycleCount,
        },
        eventLog,
      };
    case "area.split":
      return {
        ...state,
        totalChunks: state.totalChunks + ev.chunks.length,
        chunksByArea: { ...state.chunksByArea, [ev.area]: ev.chunks.length },
        eventLog,
      };
    case "cell.state": {
      const prev = state.cells[ev.criterionId];
      return {
        ...state,
        cells: {
          ...state.cells,
          [ev.criterionId]: {
            area: ev.area,
            angle: ev.angle,
            criterionId: ev.criterionId,
            state: ev.state,
            grade: ev.grade ?? prev?.grade,
            provisionalGrade: ev.provisionalGrade ?? prev?.provisionalGrade,
            clauses: ev.clauses ?? prev?.clauses,
            model: ev.model ?? prev?.model,
            detail: ev.detail ?? prev?.detail,
          },
        },
        eventLog,
      };
    }
    case "run.done":
      return {
        ...state,
        usage: ev.usage?.total ?? state.usage,
        doneSummary: `${ev.passing}/${ev.counted} passing · ${ev.fixPacketCount ?? 0} fix packet(s)`,
        terminal: "done",
        eventLog,
      };
    case "run.failed":
      return {
        ...state,
        phase: "failed",
        phaseDetail: "Audit failed",
        runError: ev.error,
        terminal: "failed",
        eventLog,
      };
    default:
      return { ...state, eventLog };
  }
}
