import type { AuditEvent } from "../core/events-schema";
import type { TokenUsage } from "../core/usage";
import { mergeTokenUsage } from "../shared/policy";

const STALL_THRESHOLD_MS = 15 * 60_000;

interface RunStatusSummary {
  runId: string;
  repo: string;
  state: "running" | "done" | "failed" | "stalled";
  phase: string;
  phaseDetail: string;
  startedAt: string | null;
  lastEventAt: string | null;
  elapsedMs: number | null;
  areasDone: number;
  areasTotal: number;
  blocksDone: number;
  blocksTotal: number;
  scorerCalls: { ok: number; failed: number; running: number; expected: number };
  usage: TokenUsage | null;
  passing: number | null;
  counted: number | null;
  fixPacketCount: number | null;
  error: string | null;
}

function resolveStatusCounts(acc: StatusAccumulator) {
  const cellAreas = [...new Set([...acc.cells.values()].map((c) => c.area))];
  const areaNames = cellAreas.length > 0 ? cellAreas : acc.declaredAreas;
  const slots = acc.activeSlots?.length ? acc.activeSlots.length : acc.modelsDual ? 2 : 1;
  const jobList = [...acc.jobs.values()];
  const areasDone = areaNames.filter((area) => {
    const areaCells = [...acc.cells.values()].filter((c) => c.area === area);
    if (areaCells.length > 0 && areaCells.every((c) => c.done)) return true;
    const areaJobs = jobList.filter((j) => j.area === area);
    const expectedForArea = (acc.chunksByArea.get(area) ?? 1) * slots;
    return (
      areaJobs.length > 0 &&
      areaJobs.length >= expectedForArea &&
      areaJobs.every((j) => j.status === "done" || j.status === "failed")
    );
  }).length;
  const totalChunks = [...acc.chunksByArea.values()].reduce((s, n) => s + n, 0);
  const ok = jobList.filter((j) => j.status === "done").length;
  const failed = jobList.filter((j) => j.status === "failed").length;
  const running = jobList.filter((j) => j.status === "running").length;
  const expected = Math.max(jobList.length, acc.expectedScorerCalls ?? totalChunks * slots);
  return {
    areasDone,
    areasTotal: areaNames.length,
    blocksDone: [...acc.cells.values()].filter((c) => c.done).length,
    blocksTotal: acc.cells.size,
    scorerCalls: { ok, failed, running, expected },
  };
}

interface StatusAccumulator {
  declaredAreas: string[];
  cells: Map<string, { area: string; done: boolean }>;
  chunksByArea: Map<string, number>;
  jobs: Map<string, { area?: string; status: "running" | "done" | "failed" }>;
  activeSlots: ("a" | "b")[] | null;
  modelsDual: boolean;
  expectedScorerCalls: number | null;
  phase: string;
  phaseDetail: string;
  terminal: "done" | "failed" | null;
  startedAt: string | null;
  lastEventAt: string | null;
  usage: TokenUsage | null;
  passing: number | null;
  counted: number | null;
  fixPacketCount: number | null;
  error: string | null;
}

function applyStatusEvent(acc: StatusAccumulator, ev: AuditEvent): void {
  acc.lastEventAt = ev.at;
  if (!acc.startedAt) acc.startedAt = ev.at;
  switch (ev.type) {
    case "run.started":
      acc.declaredAreas = ev.areas;
      acc.modelsDual = Boolean(ev.models?.scorerA && ev.models?.scorerB);
      return;
    case "phase.changed":
      acc.phase = ev.phase;
      acc.phaseDetail = ev.detail;
      if (ev.activeSlots) acc.activeSlots = ev.activeSlots;
      if (ev.expectedScorerCalls !== undefined) acc.expectedScorerCalls = ev.expectedScorerCalls;
      return;
    case "area.split":
      acc.chunksByArea.set(ev.area, ev.chunks.length);
      return;
    case "cell.state":
      acc.cells.set(ev.criterionId, {
        area: ev.area,
        done: Boolean(ev.grade) || ev.state === "settled" || ev.state === "failed",
      });
      return;
    case "scorer.started":
      acc.jobs.set(ev.key, { area: ev.area, status: "running" });
      return;
    case "scorer.done":
      acc.jobs.set(ev.key, {
        area: ev.area ?? acc.jobs.get(ev.key)?.area,
        status: ev.ok ? "done" : "failed",
      });
      if (ev.usage) acc.usage = mergeTokenUsage(acc.usage, ev.usage);
      return;
    case "checker.done":
    case "broad.done":
      if (ev.usage) acc.usage = mergeTokenUsage(acc.usage, ev.usage);
      return;
    case "run.done":
      acc.terminal = "done";
      acc.passing = ev.passing;
      acc.counted = ev.counted;
      acc.fixPacketCount = ev.fixPacketCount ?? null;
      if (ev.usage?.total) acc.usage = ev.usage.total;
      return;
    case "run.failed":
      acc.terminal = "failed";
      acc.error = ev.error;
      return;
  }
}

/** Summarize an audit run's validated events.jsonl stream into a compact status snapshot. */
export function summarizeRunEvents(
  events: readonly AuditEvent[],
  repoSlug: string,
  runId: string,
  nowMs = Date.now(),
): RunStatusSummary {
  const acc: StatusAccumulator = {
    declaredAreas: [],
    cells: new Map(),
    chunksByArea: new Map(),
    jobs: new Map(),
    activeSlots: null,
    modelsDual: true,
    expectedScorerCalls: null,
    phase: "starting",
    phaseDetail: "Starting…",
    terminal: null,
    startedAt: null,
    lastEventAt: null,
    usage: null,
    passing: null,
    counted: null,
    fixPacketCount: null,
    error: null,
  };
  for (const ev of events) applyStatusEvent(acc, ev);

  const startMs = acc.startedAt ? Date.parse(acc.startedAt) : Number.NaN;
  const lastMs = acc.lastEventAt ? Date.parse(acc.lastEventAt) : Number.NaN;
  const stalled = !acc.terminal && (!Number.isFinite(lastMs) || nowMs - lastMs > STALL_THRESHOLD_MS);
  const state = acc.terminal ?? (stalled ? "stalled" : "running");
  const endMs = acc.terminal && Number.isFinite(lastMs) ? lastMs : nowMs;

  return {
    runId,
    repo: repoSlug,
    state,
    phase: acc.phase,
    phaseDetail: acc.phaseDetail,
    startedAt: acc.startedAt,
    lastEventAt: acc.lastEventAt,
    elapsedMs: Number.isFinite(startMs) ? Math.max(0, endMs - startMs) : null,
    ...resolveStatusCounts(acc),
    usage: acc.usage,
    passing: acc.passing,
    counted: acc.counted,
    fixPacketCount: acc.fixPacketCount,
    error: acc.error,
  };
}
