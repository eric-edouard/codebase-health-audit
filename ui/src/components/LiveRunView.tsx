import { useEffect, useState } from "preact/hooks";
import type { AuditEvent } from "../types";
import { type CellLive, type ClauseDot, type JobLive, LiveCellModal } from "./LiveCellModal";

interface LiveRunViewProps {
  repoSlug: string;
  runId: string;
  streamUrl: string;
  selectedCellId: string | null;
  onSelectCell: (criterionId: string | null) => void;
  onFinished: () => void;
}

interface ToolState {
  tool: string;
  status: "running" | "done" | "skipped" | "failed";
  findingCount?: number;
  durationMs?: number;
  sampleFindings?: string[];
  reason?: string;
}

const CELL_STATE_STYLE: Record<string, string> = {
  queued: "bg-stone-200/60 text-[var(--fg-muted)] dark:bg-stone-800/60 dark:text-stone-400",
  "static-running": "bg-sky-500/15 text-sky-700 dark:text-sky-300 animate-pulse",
  "static-pass": "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  "static-fail": "bg-rose-500/15 text-rose-700 dark:text-rose-300",
  "scorer-a": "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 animate-pulse",
  "scorer-b": "bg-violet-500/15 text-violet-700 dark:text-violet-300 animate-pulse",
  "cross-checking": "bg-amber-500/15 text-amber-700 dark:text-amber-300 animate-pulse",
  settled: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  failed: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
};

export function LiveRunView({
  repoSlug,
  runId,
  streamUrl,
  selectedCellId,
  onSelectCell,
  onFinished,
}: LiveRunViewProps) {
  const [phase, setPhase] = useState("connecting");
  const [phaseDetail, setPhaseDetail] = useState("Opening live audit stream…");
  const [tools, setTools] = useState<Record<string, ToolState>>({});
  const [cells, setCells] = useState<Record<string, CellLive>>({});
  const [jobs, setJobs] = useState<Record<string, JobLive>>({});
  const [graphInfo, setGraphInfo] = useState<string | null>(null);
  const [doneSummary, setDoneSummary] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [eventLog, setEventLog] = useState<AuditEvent[]>([]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onSelectCell(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onSelectCell]);

  useEffect(() => {
    const es = new EventSource(streamUrl);
    es.onmessage = (msg) => {
      const ev = JSON.parse(msg.data) as AuditEvent;
      setEventLog((prev) => [...prev.slice(-80), ev]);

      if (ev.type === "phase.changed") {
        setPhase(String(ev.phase ?? ""));
        setPhaseDetail(String(ev.detail ?? ""));
      } else if (ev.type === "static.tool.started") {
        const tool = String(ev.tool);
        setTools((prev) => ({ ...prev, [tool]: { tool, status: "running" } }));
      } else if (ev.type === "static.tool.done") {
        const tool = String(ev.tool);
        setTools((prev) => ({
          ...prev,
          [tool]: {
            tool,
            status: (ev.status as ToolState["status"]) ?? "done",
            findingCount: Number(ev.findingCount ?? 0),
            durationMs: Number(ev.durationMs ?? 0),
            sampleFindings: Array.isArray(ev.sampleFindings) ? (ev.sampleFindings as string[]) : [],
            reason: typeof ev.reason === "string" ? ev.reason : undefined,
          },
        }));
      } else if (ev.type === "graph.done") {
        setGraphInfo(
          `${ev.fileCount} files · ${ev.edgeCount} edges · ${ev.cycleCount} cycle(s) · ${ev.twoWayPairCount} two-way pair(s)`,
        );
      } else if (ev.type === "cell.state") {
        const id = String(ev.criterionId);
        setCells((prev) => ({
          ...prev,
          [id]: {
            area: String(ev.area),
            angle: String(ev.angle),
            criterionId: id,
            state: String(ev.state),
            grade: (ev.grade as string | null | undefined) ?? prev[id]?.grade,
            provisionalGrade:
              (ev.provisionalGrade as string | null | undefined) ?? prev[id]?.provisionalGrade,
            clauses: Array.isArray(ev.clauses) ? (ev.clauses as ClauseDot[]) : prev[id]?.clauses,
            model: typeof ev.model === "string" ? ev.model : prev[id]?.model,
            detail: typeof ev.detail === "string" ? ev.detail : prev[id]?.detail,
          },
        }));
      } else if (ev.type === "scorer.started") {
        const key = String(ev.key);
        setJobs((prev) => ({
          ...prev,
          [key]: {
            key,
            kind: "scorer",
            model: String(ev.model ?? ""),
            status: "running",
            detail: `${ev.fileCount ?? "?"} files · ~${Math.round(Number(ev.tokens ?? 0) / 1000)}k tok`,
          },
        }));
      } else if (ev.type === "scorer.retry") {
        const key = String(ev.key);
        setJobs((prev) => ({
          ...prev,
          [key]: {
            ...(prev[key] ?? { key, kind: "scorer", model: "" }),
            status: "retrying",
            detail: `Retry #${ev.attempt}: ${String(ev.error ?? "")}`,
          },
        }));
      } else if (ev.type === "scorer.done") {
        const key = String(ev.key);
        const ok = Boolean(ev.ok);
        setJobs((prev) => ({
          ...prev,
          [key]: {
            ...(prev[key] ?? { key, kind: "scorer", model: "" }),
            status: ok ? "done" : "failed",
            detail: ok
              ? `${ev.gradeCount ?? 0} criteria in ${(Number(ev.durationMs ?? 0) / 1000).toFixed(1)}s`
              : String(ev.error ?? "failed"),
          },
        }));
      } else if (ev.type === "checker.started") {
        const key = String(ev.key);
        setJobs((prev) => ({
          ...prev,
          [key]: {
            key,
            kind: "checker",
            model: String(ev.model ?? ""),
            status: "running",
            detail: `Checking ${ev.claimCount ?? 0} disputed claim(s)`,
          },
        }));
      } else if (ev.type === "checker.done") {
        const key = String(ev.key);
        setJobs((prev) => ({
          ...prev,
          [key]: {
            ...(prev[key] ?? { key, kind: "checker", model: "" }),
            status: "done",
            detail: `${ev.confirmed} confirmed · ${ev.refuted} refuted · ${ev.unruled} unruled`,
          },
        }));
      } else if (ev.type === "broad.started") {
        setJobs((prev) => ({
          ...prev,
          broad: { key: "broad", kind: "broad", model: String(ev.model ?? ""), status: "running", detail: "Synthesizing executive Broad Read…" },
        }));
      } else if (ev.type === "broad.done") {
        setJobs((prev) => ({
          ...prev,
          broad: {
            ...(prev.broad ?? { key: "broad", kind: "broad", model: "" }),
            status: ev.ok ? "done" : "failed",
            detail: ev.ok ? `Completed in ${(Number(ev.durationMs ?? 0) / 1000).toFixed(1)}s` : String(ev.error ?? "failed"),
          },
        }));
      } else if (ev.type === "run.done") {
        setDoneSummary(`${ev.passing}/${ev.counted} passing · ${ev.fixPacketCount ?? 0} fix packet(s)`);
        es.close();
        setTimeout(onFinished, 800);
      } else if (ev.type === "run.failed") {
        setPhase("failed");
        setPhaseDetail("Audit failed");
        setRunError(String(ev.error ?? "Unknown error"));
        es.close();
      }
    };

    return () => es.close();
  }, [streamUrl, onFinished]);

  const cellList = Object.values(cells);
  const areas = [...new Set(cellList.map((c) => c.area))];
  const angles = [...new Set(cellList.map((c) => c.angle))];
  const toolList = Object.values(tools);
  const jobList = Object.values(jobs);
  const selectedCell = selectedCellId ? cells[selectedCellId] : undefined;

  return (
    <div class="max-w-5xl mx-auto py-12 px-6 space-y-10">
      <header class="space-y-2">
        <div class="flex items-center gap-3 text-xs uppercase tracking-wider text-[var(--fg-muted)]">
          <span class="inline-block w-2 h-2 rounded-full bg-indigo-500 animate-pulse" />
          <span>{repoSlug}</span>
          <span>·</span>
          <span class="font-mono">{runId}</span>
        </div>
        <h1 class="text-2xl font-medium tracking-tight">{phaseDetail}</h1>
        <p class="text-sm text-[var(--fg-muted)]">
          Phase: <span class="font-mono text-stone-700 dark:text-stone-300">{phase}</span>
          {graphInfo ? ` · ${graphInfo}` : ""}
          {doneSummary ? ` · ${doneSummary}` : ""}
        </p>
        {runError && (
          <div class="rounded-xl bg-rose-500/10 text-rose-700 dark:text-rose-300 p-4 text-sm">{runError}</div>
        )}
      </header>

      {toolList.length > 0 && (
        <section class="space-y-3">
          <h2 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Static Linters</h2>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {toolList.map((t) => (
              <div key={t.tool} class="rounded-xl bg-stone-100/80 dark:bg-stone-900/80 p-4 space-y-1.5">
                <div class="flex items-center justify-between">
                  <span class="font-medium text-sm">{t.tool}</span>
                  <span class="text-xs font-mono text-[var(--fg-muted)]">
                    {t.status === "running"
                      ? "running…"
                      : t.status === "skipped"
                        ? "skipped"
                        : `${t.findingCount ?? 0} hits · ${((t.durationMs ?? 0) / 1000).toFixed(1)}s`}
                  </span>
                </div>
                {t.reason && <div class="text-xs text-[var(--fg-muted)]">{t.reason}</div>}
                {t.sampleFindings && t.sampleFindings.length > 0 && (
                  <div class="text-[11px] font-mono text-[var(--fg-muted)] space-y-0.5 pt-1">
                    {t.sampleFindings.map((s) => (
                      <div key={s} class="truncate">{s}</div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {jobList.length > 0 && (
        <section class="space-y-3">
          <h2 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Active Scorers & Checkers</h2>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {jobList.map((j) => (
              <div key={j.key} class="rounded-xl bg-stone-100/80 dark:bg-stone-900/80 p-4 flex items-center justify-between gap-3">
                <div class="min-w-0">
                  <div class="text-sm font-medium truncate">
                    {j.key} <span class="text-xs font-normal text-[var(--fg-muted)]">({j.model})</span>
                  </div>
                  <div class="text-xs text-[var(--fg-muted)] truncate">{j.detail}</div>
                </div>
                <span class="text-xs font-mono shrink-0 text-stone-600 dark:text-stone-400">{j.status}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {areas.length > 0 && (
        <section class="space-y-3">
          <h2 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Live Matrix</h2>
          <div class="overflow-x-auto">
            <table class="w-full text-left border-collapse">
              <thead>
                <tr class="text-xs text-[var(--fg-muted)]">
                  <th class="py-2 pr-4 font-normal">Area</th>
                  {angles.map((a) => (
                    <th key={a} class="py-2 px-2 font-normal text-center">{a}</th>
                  ))}
                </tr>
              </thead>
              <tbody class="divide-y divide-stone-200/40 dark:divide-stone-800/40">
                {areas.map((area) => (
                  <tr key={area}>
                    <td class="py-2.5 pr-4 text-sm font-medium">{area}</td>
                    {angles.map((angle) => {
                      const cell = cellList.find((c) => c.area === area && c.angle === angle);
                      if (!cell) return <td key={angle} class="py-2 px-2 text-center text-[var(--fg-muted)] dark:text-[var(--fg-muted)]">·</td>;
                      const displayGrade = cell.grade ?? (cell.provisionalGrade ? `${cell.provisionalGrade}*` : cell.state);
                      return (
                        <td key={angle} class="py-2 px-2 text-center">
                          <button
                            type="button"
                            onClick={() => onSelectCell(cell.criterionId)}
                            class="inline-flex flex-col items-center gap-1 group cursor-pointer"
                            title={cell.provisionalGrade && !cell.grade ? `Provisional static: ${cell.provisionalGrade} · ${cell.state} (click to inspect live)` : `${cell.state} (click to inspect live)`}
                          >
                            <span
                              class={`inline-block px-2.5 py-1 rounded-lg text-xs font-mono transition group-hover:scale-105 ${CELL_STATE_STYLE[cell.state] ?? ""}`}
                            >
                              {displayGrade}
                            </span>
                            {cell.clauses && cell.clauses.length > 0 && (
                              <span class="flex items-center gap-0.5">
                                {cell.clauses.map((cl) => (
                                  <span
                                    key={cl.id}
                                    title={`${cl.tier}: ${cl.id} (${cl.status})`}
                                    class={`w-2 h-2 rounded-[2px] ${
                                      cl.status === "pass"
                                        ? "bg-emerald-500"
                                        : cl.status === "fail"
                                          ? "bg-rose-500"
                                          : cl.status === "disputed"
                                            ? "bg-amber-400 animate-pulse"
                                            : "bg-stone-300 dark:bg-stone-700"
                                    }`}
                                  />
                                ))}
                              </span>
                            )}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <details class="text-xs text-[var(--fg-muted)]">
        <summary class="cursor-pointer select-none">Raw event stream ({eventLog.length} events)</summary>
        <div class="mt-2 max-h-48 overflow-y-auto rounded-xl bg-stone-100/80 dark:bg-stone-900/80 p-3 font-mono space-y-1">
          {eventLog.map((e, i) => (
            <div key={`${e.at}-${i}`} class="truncate">
              {e.at.slice(11, 19)} {e.type} {JSON.stringify(e)}
            </div>
          ))}
        </div>
      </details>

      {selectedCell && (
        <LiveCellModal
          cell={selectedCell}
          stateBadgeClass={CELL_STATE_STYLE[selectedCell.state] ?? ""}
          areaJobs={jobList.filter(
            (j) => j.key.startsWith(`${selectedCell.area}:`) || j.key.startsWith(`${selectedCell.area}-`),
          )}
          cellEvents={eventLog.filter(
            (e) => e.criterionId === selectedCell.criterionId || e.area === selectedCell.area,
          )}
          onClose={() => onSelectCell(null)}
        />
      )}
    </div>
  );
}
