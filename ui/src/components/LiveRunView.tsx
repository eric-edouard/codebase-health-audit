import { useEffect, useRef, useState } from "preact/hooks";
import { formatCostUsd, formatTokens } from "../../../src/shared/policy";
import type { AuditEvent } from "../../../src/shared/types";
import { clauseDotClass } from "../styles";
import { type CellLive, LiveCellModal } from "./LiveCellModal";
import { applyLiveEvent, initialLiveState } from "./liveEvents";
import { MatrixTableShell } from "./MatrixTableShell";

interface LiveRunViewProps {
  repoSlug: string;
  runId: string;
  streamUrl: string;
  selectedCellId: string | null;
  onSelectCell: (criterionId: string | null) => void;
  onFinished: () => void;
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

function LiveMatrixSection({
  areas,
  angles,
  cellList,
  onSelectCell,
}: {
  areas: string[];
  angles: string[];
  cellList: CellLive[];
  onSelectCell: (id: string) => void;
}) {
  return (
    <section class="space-y-3">
      <h2 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Live Matrix</h2>
      <MatrixTableShell
        areas={areas}
        angles={angles}
        renderCell={(area, angle) => {
          const cell = cellList.find((c) => c.area === area && c.angle === angle);
          if (!cell) return null;
          const displayGrade =
            cell.grade ?? (cell.provisionalGrade ? `${cell.provisionalGrade}*` : cell.state);
          return (
            <button
              type="button"
              onClick={() => onSelectCell(cell.criterionId)}
              class="inline-flex flex-col items-center gap-1 group cursor-pointer"
              title={
                cell.provisionalGrade && !cell.grade
                  ? `Provisional static: ${cell.provisionalGrade} · ${cell.state} (click to inspect live)`
                  : `${cell.state} (click to inspect live)`
              }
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
                        cl.status === "disputed"
                          ? "bg-amber-400 animate-pulse"
                          : clauseDotClass(cl.status === "running" ? "pending" : cl.status)
                      }`}
                    />
                  ))}
                </span>
              )}
            </button>
          );
        }}
      />
    </section>
  );
}

function ProgressBar({ elapsedMs, expectedMs }: { elapsedMs: number; expectedMs: number }) {
  const ratio = expectedMs > 0 ? elapsedMs / expectedMs : 1;
  const overtime = ratio >= 1;
  const pct = Math.min(98, Math.max(4, Math.round(ratio * 100)));
  const label = overtime
    ? `${Math.round(elapsedMs / 1000)}s · taking longer than usual…`
    : `${Math.round(elapsedMs / 1000)}s / ~${Math.round(expectedMs / 1000)}s`;
  return (
    <div class="space-y-1">
      <div class="h-1.5 w-full rounded-full bg-stone-200/80 dark:bg-stone-800 overflow-hidden">
        <div
          class={`h-full rounded-full transition-all duration-700 ${
            overtime ? "w-full bg-indigo-500/60 animate-pulse" : "bg-indigo-500"
          }`}
          style={overtime ? undefined : { width: `${pct}%` }}
        />
      </div>
      <div class="text-[11px] font-mono text-[var(--fg-muted)]">{label}</div>
    </div>
  );
}

type JobItem = ReturnType<typeof initialLiveState>["jobs"][string];

function ActiveJobsSection({ jobList, nowMs }: { jobList: JobItem[]; nowMs: number }) {
  if (jobList.length === 0) return null;
  return (
    <section class="space-y-3">
      <h2 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Active Scorers & Checkers</h2>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {jobList.map((j) => {
          const running = j.status === "running" || j.status === "retrying";
          return (
            <div key={j.key} class="rounded-xl bg-[var(--surface-muted)] p-4 space-y-2">
              <div class="flex items-center justify-between gap-3">
                <div class="min-w-0">
                  <div class="text-sm font-medium truncate">
                    {j.key} <span class="text-xs font-normal text-[var(--fg-muted)]">({j.model})</span>
                  </div>
                  <div class="text-xs text-[var(--fg-muted)] truncate">{j.detail}</div>
                </div>
                <span class="text-xs font-mono shrink-0 text-stone-600 dark:text-stone-400">{j.status}</span>
              </div>
              {running && j.startedAtMs && j.expectedMs && (
                <ProgressBar elapsedMs={Math.max(0, nowMs - j.startedAtMs)} expectedMs={j.expectedMs} />
              )}
              {!running && j.usage && (
                <div class="text-[11px] font-mono text-[var(--fg-muted)]">
                  {formatTokens(j.usage.inputTokens)} in
                  {j.usage.cachedInputTokens > 0
                    ? ` · ${formatTokens(j.usage.cachedInputTokens)} cached`
                    : ""}
                  {" · "}
                  {formatTokens(j.usage.outputTokens)} out ·{" "}
                  {formatCostUsd(j.usage.costUsd, j.usage.estimated)}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function formatUsageSummary(u: NonNullable<ReturnType<typeof initialLiveState>["usage"]>): string {
  return `${formatTokens(u.inputTokens + u.cachedInputTokens)} in (${formatTokens(u.cachedInputTokens)} cached) · ${formatTokens(u.outputTokens)} out · ${formatCostUsd(u.costUsd, u.estimated)}`;
}

export function LiveRunView({
  repoSlug,
  runId,
  streamUrl,
  selectedCellId,
  onSelectCell,
  onFinished,
}: LiveRunViewProps) {
  const [live, setLive] = useState(initialLiveState);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;

  useEffect(() => {
    if (live.terminal) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [live.terminal]);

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
      setLive((prev) => applyLiveEvent(prev, ev));
      if (ev.type === "run.done") {
        es.close();
        setTimeout(() => finishedRef.current(), 800);
      } else if (ev.type === "run.failed") {
        es.close();
      }
    };
    es.onerror = () => {
      setLive((prev) =>
        prev.terminal
          ? prev
          : applyLiveEvent(prev, {
              type: "run.failed",
              at: new Date().toISOString(),
              error: "Live stream unavailable (run missing or disconnected).",
            }),
      );
      es.close();
    };
    return () => es.close();
  }, [streamUrl]);

  const { phase, phaseDetail, tools, cells, jobs, graphInfo, doneSummary, runError, eventLog } = live;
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
          {live.usage ? ` · ${formatUsageSummary(live.usage)}` : ""}
        </p>
        {!live.terminal && live.startedAtMs && (
          <ProgressBar
            elapsedMs={Math.max(0, nowMs - live.startedAtMs)}
            expectedMs={live.estimates?.totalMs ?? Math.max(60_000, jobList.length * 45_000)}
          />
        )}
        {runError && (
          <div class="rounded-xl bg-rose-500/10 text-rose-700 dark:text-rose-300 p-4 text-sm">{runError}</div>
        )}
      </header>

      {toolList.length > 0 && (
        <section class="space-y-3">
          <h2 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Static Linters</h2>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {toolList.map((t) => (
              <div key={t.tool} class="rounded-xl bg-[var(--surface-muted)] p-4 space-y-1.5">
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
                      <div key={s} class="truncate">
                        {s}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      <ActiveJobsSection jobList={jobList} nowMs={nowMs} />

      {areas.length > 0 && (
        <LiveMatrixSection areas={areas} angles={angles} cellList={cellList} onSelectCell={onSelectCell} />
      )}

      <details class="text-xs text-[var(--fg-muted)]">
        <summary class="cursor-pointer select-none">Raw event stream ({eventLog.length} events)</summary>
        <div class="mt-2 max-h-48 overflow-y-auto rounded-xl bg-[var(--surface-muted)] p-3 font-mono space-y-1">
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
            (e) =>
              ("criterionId" in e && e.criterionId === selectedCell.criterionId) ||
              ("area" in e && e.area === selectedCell.area),
          )}
          onClose={() => onSelectCell(null)}
        />
      )}
    </div>
  );
}
