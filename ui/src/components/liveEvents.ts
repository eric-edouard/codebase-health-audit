import type { AuditEventPayload as AuditEvent } from "../../../src/shared/types";
import type { CellLive, ClauseDot, JobLive } from "./LiveCellModal";

interface ToolState {
  tool: string;
  status: "running" | "done" | "skipped" | "failed";
  findingCount?: number;
  durationMs?: number;
  sampleFindings?: string[];
  reason?: string;
}

interface LiveStreamState {
  phase: string;
  phaseDetail: string;
  tools: Record<string, ToolState>;
  cells: Record<string, CellLive>;
  jobs: Record<string, JobLive>;
  graphInfo: string | null;
  doneSummary: string | null;
  runError: string | null;
  eventLog: AuditEvent[];
  terminal: "done" | "failed" | null;
}

export function initialLiveState(): LiveStreamState {
  return {
    phase: "starting",
    phaseDetail: "Preparing isolated git snapshot…",
    tools: {},
    cells: {},
    jobs: {},
    graphInfo: null,
    doneSummary: null,
    runError: null,
    eventLog: [],
    terminal: null,
  };
}

const JOB_HANDLERS: Record<string, (jobs: Record<string, JobLive>, ev: AuditEvent) => JobLive> = {
  "scorer.started": (_jobs, ev) => ({
    key: String(ev.key),
    kind: "scorer",
    model: String(ev.model ?? ""),
    status: "running",
    detail: `${ev.fileCount ?? "?"} files · ~${Math.round(Number(ev.tokens ?? 0) / 1000)}k tok`,
  }),
  "scorer.retry": (jobs, ev) => ({
    ...(jobs[String(ev.key)] ?? { key: String(ev.key), kind: "scorer", model: "" }),
    status: "retrying",
    detail: `Retry #${ev.attempt}: ${String(ev.error ?? "")}`,
  }),
  "scorer.done": (jobs, ev) => {
    const ok = Boolean(ev.ok);
    const key = String(ev.key);
    return {
      ...(jobs[key] ?? { key, kind: "scorer", model: "" }),
      status: ok ? "done" : "failed",
      detail: ok
        ? `${ev.gradeCount ?? 0} criteria in ${(Number(ev.durationMs ?? 0) / 1000).toFixed(1)}s`
        : String(ev.error ?? "failed"),
    };
  },
  "checker.started": (_jobs, ev) => ({
    key: String(ev.key),
    kind: "checker",
    model: String(ev.model ?? ""),
    status: "running",
    detail: `Checking ${ev.claimCount ?? 0} disputed claim(s)`,
  }),
  "checker.done": (jobs, ev) => ({
    ...(jobs[String(ev.key)] ?? { key: String(ev.key), kind: "checker", model: "" }),
    status: "done",
    detail: `${ev.confirmed} confirmed · ${ev.refuted} refuted · ${ev.unruled} unruled`,
  }),
  "broad.started": (_jobs, ev) => ({
    key: "broad",
    kind: "broad",
    model: String(ev.model ?? ""),
    status: "running",
    detail: "Synthesizing executive Broad Read…",
  }),
  "broad.done": (jobs, ev) => ({
    ...(jobs.broad ?? { key: "broad", kind: "broad", model: "" }),
    status: ev.ok ? "done" : "failed",
    detail: ev.ok
      ? `Completed in ${(Number(ev.durationMs ?? 0) / 1000).toFixed(1)}s`
      : String(ev.error ?? "failed"),
  }),
};

function mergeCellState(prev: CellLive | undefined, ev: AuditEvent): CellLive {
  return {
    area: String(ev.area),
    angle: String(ev.angle),
    criterionId: String(ev.criterionId),
    state: String(ev.state),
    grade: (ev.grade as string | null | undefined) ?? prev?.grade,
    provisionalGrade: (ev.provisionalGrade as string | null | undefined) ?? prev?.provisionalGrade,
    clauses: Array.isArray(ev.clauses) ? (ev.clauses as ClauseDot[]) : prev?.clauses,
    model: typeof ev.model === "string" ? ev.model : prev?.model,
    detail: typeof ev.detail === "string" ? ev.detail : prev?.detail,
  };
}

function mergeToolDone(ev: AuditEvent): ToolState {
  return {
    tool: String(ev.tool),
    status: (ev.status as ToolState["status"]) ?? "done",
    findingCount: Number(ev.findingCount ?? 0),
    durationMs: Number(ev.durationMs ?? 0),
    sampleFindings: Array.isArray(ev.sampleFindings) ? (ev.sampleFindings as string[]) : [],
    reason: typeof ev.reason === "string" ? ev.reason : undefined,
  };
}

export function applyLiveEvent(state: LiveStreamState, ev: AuditEvent): LiveStreamState {
  const eventLog = [...state.eventLog.slice(-80), ev];
  const jobFn = JOB_HANDLERS[ev.type];
  if (jobFn) {
    const updated = jobFn(state.jobs, ev);
    return { ...state, jobs: { ...state.jobs, [updated.key]: updated }, eventLog };
  }
  switch (ev.type) {
    case "phase.changed":
      return { ...state, phase: String(ev.phase ?? ""), phaseDetail: String(ev.detail ?? ""), eventLog };
    case "static.tool.started": {
      const tool = String(ev.tool);
      return { ...state, tools: { ...state.tools, [tool]: { tool, status: "running" } }, eventLog };
    }
    case "static.tool.done": {
      const t = mergeToolDone(ev);
      return { ...state, tools: { ...state.tools, [t.tool]: t }, eventLog };
    }
    case "graph.done":
      return {
        ...state,
        graphInfo: `${ev.fileCount} files · ${ev.edgeCount} edges · ${ev.cycleCount} cycle(s) · ${ev.twoWayPairCount} two-way pair(s)`,
        eventLog,
      };
    case "cell.state": {
      const id = String(ev.criterionId);
      return { ...state, cells: { ...state.cells, [id]: mergeCellState(state.cells[id], ev) }, eventLog };
    }
    case "run.done":
      return {
        ...state,
        doneSummary: `${ev.passing}/${ev.counted} passing · ${ev.fixPacketCount ?? 0} fix packet(s)`,
        terminal: "done",
        eventLog,
      };
    case "run.failed":
      return {
        ...state,
        phase: "failed",
        phaseDetail: "Audit failed",
        runError: String(ev.error ?? "Unknown error"),
        terminal: "failed",
        eventLog,
      };
    default:
      return { ...state, eventLog };
  }
}
