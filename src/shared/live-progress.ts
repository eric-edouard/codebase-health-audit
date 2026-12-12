import type { StoredScoreboard } from "../core/scoreboard-schema";
import type { TokenUsage } from "../core/usage";
import { mergeTokenUsage } from "./policy";
import type { AuditEvent } from "./types";

export type LiveModels = StoredScoreboard["models"] | null | undefined;

interface ClauseDot {
  id: string;
  tier: string;
  status: "pending" | "pass" | "fail" | "running" | "disputed";
}

export interface CellLive {
  area: string;
  angle: string;
  criterionId: string;
  state: string;
  grade?: string | null;
  provisionalGrade?: string | null;
  votes?: Extract<AuditEvent, { type: "cell.state" }>["votes"];
  clauses?: ClauseDot[];
  model?: string;
  detail?: string;
}

export interface JobLive {
  key: string;
  kind: "scorer" | "checker" | "broad";
  area?: string;
  slot?: "a" | "b";
  model: string;
  status: "running" | "retrying" | "done" | "failed";
  detail: string;
  startedAtMs?: number;
  expectedMs?: number;
  durationMs?: number;
  usage?: TokenUsage;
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

export interface LiveStreamState {
  providers: Record<string, Extract<AuditEvent, { type: "provider.state" }>>;
  measurements: Record<string, Extract<AuditEvent, { type: "measurement" }> & { startedAtMs: number }>;
  stages: { phase: string; startedAtMs: number; endedAtMs?: number }[];
  resolvedRunId: string | null;
  phase: string;
  phaseDetail: string;
  areas: string[];
  models: LiveModels;
  activeSlots: ("a" | "b")[] | null;
  expectedScorerCalls: number | null;
  graphStats: LiveGraphStats | null;
  totalChunks: number;
  chunksByArea: Record<string, number>;
  tools: Record<string, ToolState>;
  cells: Record<string, CellLive>;
  jobs: Record<string, JobLive>;
  estimates: RunEstimates | null;
  startedAt: string | null;
  lastEventAt: string | null;
  startedAtMs: number | null;
  usage: TokenUsage | null;
  passing: number | null;
  counted: number | null;
  fixPacketCount: number | null;
  doneSummary: string | null;
  runError: string | null;
  eventLog: AuditEvent[];
  terminal: "done" | "failed" | null;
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

function activeSlotCount(models: LiveModels, activeSlots: readonly ("a" | "b")[] | null): number {
  if (activeSlots && activeSlots.length > 0) return activeSlots.length;
  return models?.scorerA && models?.scorerB ? 2 : 1;
}

/** An area is scored once every expected scorer call (chunks × active slots) has finished. */
export function isAreaScoringDone(
  areaJobs: JobLive[],
  expectedChunks: number,
  models: LiveModels,
  activeSlots: readonly ("a" | "b")[] | null = null,
): boolean {
  const scorerJobs = areaJobs.filter((j) => j.kind === "scorer");
  const slots = activeSlotCount(models, activeSlots);
  return (
    scorerJobs.length > 0 &&
    scorerJobs.length >= expectedChunks * slots &&
    scorerJobs.every((j) => j.status === "done" || j.status === "failed")
  );
}

function isCellDone(c: { grade?: string | null; state: string }): boolean {
  return Boolean(c.grade) || c.state === "settled" || c.state === "failed";
}

/** Single source of truth for live progress counts shared by both the web UI and `codebase-health status`. */
export function computeLiveProgress(live: LiveStreamState, nowMs = Date.now()) {
  const last = Date.parse(live.lastEventAt ?? "");
  const activityAgeMs = Number.isFinite(last) ? Math.max(0, nowMs - last) : null;
  const stalled = !live.terminal && (activityAgeMs === null || activityAgeMs > 15 * 60_000);
  const cells = Object.values(live.cells);
  const totalBlocks = cells.length;
  const doneBlocks = cells.filter(isCellDone).length;
  const scorerJobs = Object.values(live.jobs).filter((j) => j.kind === "scorer");
  const slotsPerChunk = activeSlotCount(live.models, live.activeSlots);
  const cellAreas = [...new Set(cells.map((c) => c.area))];
  const areaNames = cellAreas.length > 0 ? cellAreas : live.areas;
  const totalAreas = areaNames.length;
  const doneAreas = areaNames.filter((a) => {
    const areaCells = cells.filter((c) => c.area === a);
    if (areaCells.length > 0 && areaCells.every(isCellDone)) return true;
    return isAreaScoringDone(
      scorerJobs.filter((j) => j.area === a),
      live.chunksByArea[a] ?? 1,
      live.models,
      live.activeSlots,
    );
  }).length;
  const okScorers = scorerJobs.filter((j) => j.status === "done").length;
  const failedScorers = scorerJobs.filter((j) => j.status === "failed").length;
  const runningScorers = scorerJobs.filter((j) => j.status === "running" || j.status === "retrying").length;
  const doneScorers = okScorers + failedScorers;
  const expectedScorers = Math.max(
    scorerJobs.length,
    live.expectedScorerCalls ?? live.totalChunks * slotsPerChunk,
  );
  const blockRatio = totalBlocks > 0 ? doneBlocks / totalBlocks : 0;
  const jobRatio = expectedScorers > 0 ? doneScorers / expectedScorers : 0;
  return {
    activityAgeMs,
    stalled,
    totalAreas,
    doneAreas,
    totalBlocks,
    doneBlocks,
    okScorers,
    failedScorers,
    runningScorers,
    doneScorers,
    expectedScorers,
    ratio: Math.max(blockRatio, jobRatio * 0.9),
  };
}

export function initialLiveState(): LiveStreamState {
  return {
    providers: {},
    measurements: {},
    stages: [],
    resolvedRunId: null,
    phase: "starting",
    phaseDetail: "Preparing isolated git snapshot…",
    areas: [],
    models: null,
    activeSlots: null,
    expectedScorerCalls: null,
    graphStats: null,
    totalChunks: 0,
    chunksByArea: {},
    tools: {},
    cells: {},
    jobs: {},
    estimates: null,
    startedAt: null,
    lastEventAt: null,
    startedAtMs: null,
    usage: null,
    passing: null,
    counted: null,
    fixPacketCount: null,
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
  const base: JobLive = jobs[ev.key] ?? {
    key: ev.key,
    kind: "scorer",
    model: "",
    status: "running",
    detail: "",
  };
  if (ev.type === "scorer.retry") {
    return { ...base, status: "retrying", detail: `Retry #${ev.attempt}: ${ev.error}` };
  }
  return {
    ...base,
    area: ev.area ?? base.area,
    slot: ev.slot ?? base.slot,
    status: ev.ok ? "done" : "failed",
    durationMs: ev.durationMs,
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
    case "checker.retry":
      return {
        ...(jobs[ev.key] ?? { key: ev.key, kind: "checker", model: "" }),
        status: "retrying",
        detail: ev.error,
      };
    case "checker.done":
      return {
        ...(jobs[ev.key] ?? { key: ev.key, kind: "checker", model: "" }),
        status: ev.ok === false ? "failed" : "done",
        durationMs: ev.durationMs,
        usage: ev.usage,
        detail: ev.error ?? `${ev.confirmed} confirmed · ${ev.refuted} refuted · ${ev.unruled} unruled`,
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
        durationMs: ev.durationMs,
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

// Older workers emitted failed with an explicit null for settled unknowns.
export function recordedCellState(ev: Pick<Extract<AuditEvent, { type: "cell.state" }>, "state" | "grade">) {
  return ev.state === "failed" && ev.grade === null ? "settled" : ev.state;
}

function applyCellEvent(
  cells: Record<string, CellLive>,
  ev: Extract<AuditEvent, { type: "cell.state" }>,
): Record<string, CellLive> {
  const prev = cells[ev.criterionId];
  return {
    ...cells,
    [ev.criterionId]: {
      area: ev.area,
      angle: ev.angle,
      criterionId: ev.criterionId,
      state: recordedCellState(ev),
      grade: ev.grade === undefined ? prev?.grade : ev.grade,
      provisionalGrade:
        ev.state === "settled" || ev.state === "failed"
          ? null
          : ev.provisionalGrade === undefined
            ? prev?.provisionalGrade
            : ev.provisionalGrade,
      votes: ev.votes ?? prev?.votes,
      clauses: ev.clauses ?? prev?.clauses,
      model: ev.model ?? prev?.model,
      detail: ev.detail ?? prev?.detail,
    },
  };
}

function advance(state: LiveStreamState, ev: AuditEvent, at: number): LiveStreamState {
  let phase = state.phase;
  if (ev.type === "phase.changed") phase = ev.phase;
  if (ev.type === "graph.done") phase = "preparing";
  if (ev.type === "run.done") phase = "done";
  if (ev.type === "run.failed") phase = "failed";
  const stages = state.stages;
  const last = stages.at(-1);
  return {
    ...state,
    phase,
    stages:
      phase === last?.phase
        ? stages
        : [
            ...(last ? [...stages.slice(0, -1), { ...last, endedAtMs: at }] : []),
            ...(phase === "done" || phase === "failed" ? [] : [{ phase, startedAtMs: at }]),
          ],
    startedAt: state.startedAt ?? ev.at,
    lastEventAt: ev.at,
    eventLog: [...state.eventLog.slice(-80), ev],
  };
}

export function applyLiveEvent(state: LiveStreamState, ev: AuditEvent): LiveStreamState {
  if (state.terminal) return state;
  const at = eventTimeMs(ev);
  const base = advance(state, ev, at);
  if (ev.type === "run.started") {
    return {
      ...base,
      resolvedRunId: ev.runId,
      areas: ev.areas,
      models: ev.models ?? state.models,
      estimates: ev.estimates ?? state.estimates,
      startedAtMs: eventTimeMs(ev),
    };
  }
  const jobUpdate = updateJobFromEvent(state.jobs, ev, state.estimates);
  if (jobUpdate) {
    const nextUsage =
      (ev.type === "scorer.done" || ev.type === "checker.done" || ev.type === "broad.done") && ev.usage
        ? mergeTokenUsage(state.usage, ev.usage)
        : state.usage;
    return { ...base, jobs: { ...state.jobs, [jobUpdate.key]: jobUpdate }, usage: nextUsage };
  }
  const toolUpdate = updateToolFromEvent(ev);
  if (toolUpdate) {
    return { ...base, tools: { ...state.tools, [toolUpdate.tool]: toolUpdate } };
  }
  switch (ev.type) {
    case "provider.state":
      return { ...base, providers: { ...state.providers, [ev.provider]: ev } };
    case "measurement":
      return {
        ...base,
        measurements: {
          ...state.measurements,
          [ev.name]: { ...ev, startedAtMs: state.measurements[ev.name]?.startedAtMs ?? at },
        },
      };
    case "phase.changed":
      return {
        ...base,
        phase: ev.phase,
        phaseDetail: ev.detail,
        activeSlots: ev.activeSlots ?? state.activeSlots,
        expectedScorerCalls: ev.expectedScorerCalls ?? state.expectedScorerCalls,
      };
    case "graph.done":
      return {
        ...base,
        phaseDetail: "Graph complete. Preparing audit…",
        graphStats: { fileCount: ev.fileCount, edgeCount: ev.edgeCount, cycleCount: ev.cycleCount },
      };
    case "area.split":
      return {
        ...base,
        totalChunks: state.totalChunks + ev.chunks.length,
        chunksByArea: { ...state.chunksByArea, [ev.area]: ev.chunks.length },
      };
    case "cell.state":
      return { ...base, cells: applyCellEvent(state.cells, ev) };
    case "run.done":
      return {
        ...base,
        usage: ev.usage?.total ?? state.usage,
        passing: ev.passing,
        counted: ev.counted,
        fixPacketCount: ev.fixPacketCount ?? null,
        doneSummary: `${ev.passing}/${ev.counted} passing · ${ev.fixPacketCount ?? 0} fix packet(s)`,
        terminal: "done",
      };
    case "run.failed":
      return {
        ...base,
        phase: "failed",
        phaseDetail: "Audit failed",
        runError: ev.error,
        terminal: "failed",
      };
    default:
      return base;
  }
}
