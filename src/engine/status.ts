import type { AuditEvent } from "../core/events-schema";
import type { TokenUsage } from "../core/usage";
import { applyLiveEvent, computeLiveProgress, initialLiveState } from "../shared/live-progress";

interface RunStatusSummary {
  coverage?: Extract<AuditEvent, { type: "run.done" }>["coverage"];
  runId: string;
  repo: string;
  state: "running" | "done" | "failed" | "stalled";
  providers: ReturnType<typeof initialLiveState>["providers"];
  activityAgeMs: number | null;
  phase: string;
  phaseDetail: string;
  startedAt: string | null;
  lastEventAt: string | null;
  elapsedMs: number | null;
  areasDone: number;
  areasTotal: number;
  blocksDone: number;
  blocksTotal: number;
  reused: number;
  scorerCalls: { ok: number; failed: number; running: number; expected: number };
  usage: TokenUsage | null;
  passing: number | null;
  counted: number | null;
  fixPacketCount: number | null;
  error: string | null;
}

/** Summarize an audit run's validated events.jsonl stream using the shared live progress reducer. */
export function summarizeRunEvents(
  events: readonly AuditEvent[],
  repoSlug: string,
  runId: string,
  nowMs = Date.now(),
): RunStatusSummary {
  let state = initialLiveState();
  for (const ev of events) state = applyLiveEvent(state, ev);
  const prog = computeLiveProgress(state, nowMs);

  const startMs = state.startedAt ? Date.parse(state.startedAt) : Number.NaN;
  const lastMs = state.lastEventAt ? Date.parse(state.lastEventAt) : Number.NaN;
  const runState = state.terminal ?? (prog.stalled ? "stalled" : "running");
  const endMs = state.terminal && Number.isFinite(lastMs) ? lastMs : nowMs;

  return {
    runId,
    repo: repoSlug,
    state: runState,
    coverage: events.find((e) => e.type === "run.done")?.coverage,
    providers: state.providers,
    activityAgeMs: prog.activityAgeMs,
    phase: state.phase,
    phaseDetail: state.phaseDetail,
    startedAt: state.startedAt,
    lastEventAt: state.lastEventAt,
    elapsedMs: Number.isFinite(startMs) ? Math.max(0, endMs - startMs) : null,
    areasDone: prog.doneAreas,
    areasTotal: prog.totalAreas,
    blocksDone: prog.doneBlocks,
    blocksTotal: prog.totalBlocks,
    reused: events.filter((e) => e.type === "scorer.done" && e.reused).length,
    scorerCalls: {
      ok: prog.okScorers,
      failed: prog.failedScorers,
      running: prog.runningScorers,
      expected: prog.expectedScorers,
    },
    usage: state.usage,
    passing: state.passing,
    counted: state.counted,
    fixPacketCount: state.fixPacketCount,
    error: state.runError,
  };
}
