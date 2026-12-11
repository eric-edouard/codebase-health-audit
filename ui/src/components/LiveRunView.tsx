import { useEffect, useRef, useState } from "preact/hooks";
import type { Grade } from "../../../src/core/schemas";
import { formatCostUsd, formatTokens } from "../../../src/shared/policy";
import type { AuditEvent } from "../../../src/shared/types";
import { clauseDotClass, gradeBadgeClass } from "../styles";
import { type CellLive, LiveCellModal } from "./LiveCellModal";
import { applyLiveEvent, initialLiveState } from "./liveEvents";
import { GradeTile, MatrixTableShell } from "./MatrixTableShell";

interface LiveRunViewProps {
  repoSlug: string;
  runId: string;
  streamUrl: string;
  selectedCellId: string | null;
  onSelectCell: (criterionId: string | null) => void;
  onFinished: () => void;
}

/** Tone for cells that have no grade yet; graded and provisional cells use the grade ramp. */
const CELL_STATE_STYLE: Record<string, string> = {
  queued: "bg-stone-200/60 text-[var(--fg-muted)] dark:bg-stone-800/70",
  "static-running": "bg-stone-200/60 dark:bg-stone-800/70 live-shimmer",
  "static-pass": "bg-good-100 text-good-800 dark:bg-good-900 dark:text-good-200",
  "static-fail": "bg-bad-500/15 text-bad-600 dark:text-bad-300",
  "scorer-a": "bg-live-500/10 text-live-700 dark:text-live-300 live-shimmer",
  "scorer-b": "bg-live-500/10 text-live-700 dark:text-live-300 live-shimmer",
  "cross-checking": "bg-warn-500/15 text-warn-700 dark:text-warn-300 live-shimmer",
  settled: "bg-stone-200/60 dark:bg-stone-800/70",
  failed: "bg-bad-500/15 text-bad-600 dark:text-bad-300",
};

const STATE_GLYPH: Record<string, string> = {
  "scorer-a": "A",
  "scorer-b": "B",
  "cross-checking": "⇄",
  failed: "?",
};

function liveTone(cell: CellLive): string {
  if (cell.grade) return gradeBadgeClass(cell.grade as Grade);
  if (cell.provisionalGrade) return `${gradeBadgeClass(cell.provisionalGrade as Grade)} opacity-60`;
  return CELL_STATE_STYLE[cell.state] ?? "";
}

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
    <section class="space-y-3 animate-enter">
      <h2 class="section-label">Live Matrix</h2>
      <MatrixTableShell
        areas={areas}
        angles={angles}
        renderCell={(area, angle) => {
          const cell = cellList.find((c) => c.area === area && c.angle === angle);
          if (!cell) return null;
          return (
            <GradeTile
              cellId={cell.criterionId}
              label={
                cell.grade ??
                (cell.provisionalGrade ? `${cell.provisionalGrade}*` : (STATE_GLYPH[cell.state] ?? ""))
              }
              tone={liveTone(cell)}
              settleKey={`${cell.state}:${cell.grade ?? cell.provisionalGrade ?? ""}`}
              title={
                cell.provisionalGrade && !cell.grade
                  ? `Provisional static: ${cell.provisionalGrade} · ${cell.state} (click to inspect live)`
                  : `${cell.state} (click to inspect live)`
              }
              dots={(cell.clauses ?? []).map((cl) => ({
                id: cl.id,
                title: `${cl.tier}: ${cl.id} (${cl.status})`,
                class:
                  cl.status === "disputed"
                    ? "bg-warn-400 animate-pulse"
                    : cl.status === "running"
                      ? "bg-live-400 animate-pulse"
                      : clauseDotClass(cl.status),
              }))}
              onSelect={() => onSelectCell(cell.criterionId)}
            />
          );
        }}
      />
    </section>
  );
}

/** Time against the usual time; past the estimate it eases into an indeterminate sweep. */
function ProgressBar({ elapsedMs, expectedMs }: { elapsedMs: number; expectedMs: number }) {
  const ratio = expectedMs > 0 ? elapsedMs / expectedMs : 1;
  const overtime = ratio >= 1;
  const pct = Math.min(98, Math.max(4, Math.round(ratio * 100)));
  const label = overtime
    ? `${Math.round(elapsedMs / 1000)}s · taking longer than usual…`
    : `${Math.round(elapsedMs / 1000)}s / ~${Math.round(expectedMs / 1000)}s`;
  return (
    <div class="space-y-1.5">
      <div class="relative h-1.5 w-full bg-stone-200/80 dark:bg-stone-800 overflow-hidden">
        {overtime ? (
          <div class="absolute inset-y-0 w-2/5 bg-warn-400 animate-indeterminate" />
        ) : (
          <div
            class="h-full bg-live-500 transition-[width] duration-1000 ease-linear"
            style={{ width: `${pct}%` }}
          />
        )}
      </div>
      <div
        class={`text-xs tabular-nums transition-colors ${overtime ? "text-warn-600 dark:text-warn-300" : "text-[var(--fg-muted)]"}`}
      >
        {label}
      </div>
    </div>
  );
}

type LiveState = ReturnType<typeof initialLiveState>;
type JobItem = LiveState["jobs"][string];

function ActiveJobsSection({ jobList, nowMs }: { jobList: JobItem[]; nowMs: number }) {
  if (jobList.length === 0) return null;
  return (
    <section class="space-y-3">
      <h2 class="section-label">Active Scorers & Checkers</h2>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {jobList.map((j, i) => {
          const running = j.status === "running" || j.status === "retrying";
          return (
            <div key={j.key} style={{ "--i": i }} class="glass p-4 space-y-3 animate-enter">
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

function StaticToolsSection({ toolList }: { toolList: LiveState["tools"][string][] }) {
  if (toolList.length === 0) return null;
  return (
    <section class="space-y-3">
      <h2 class="section-label">Static Linters</h2>
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {toolList.map((t, i) => (
          <div key={t.tool} style={{ "--i": i }} class="glass p-4 space-y-1.5 animate-enter">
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
      <header class="space-y-3">
        <div class="flex items-center gap-3 section-label">
          <span class="inline-block w-2 h-2 bg-live-500 animate-pulse" />
          <span>{repoSlug}</span>
          <span>·</span>
          <span class="font-mono">{runId}</span>
        </div>
        <h1
          key={phaseDetail}
          style={{ viewTransitionName: "hero" }}
          class="text-3xl font-semibold tracking-[-0.03em] animate-enter"
        >
          {phaseDetail}
        </h1>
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
        {runError && <div class="bg-bad-500/10 text-bad-700 dark:text-bad-300 p-4 text-sm">{runError}</div>}
      </header>

      {areas.length > 0 && (
        <LiveMatrixSection areas={areas} angles={angles} cellList={cellList} onSelectCell={onSelectCell} />
      )}

      <ActiveJobsSection jobList={jobList} nowMs={nowMs} />

      <StaticToolsSection toolList={toolList} />

      <details class="text-xs text-[var(--fg-muted)]">
        <summary class="cursor-pointer select-none">Raw event stream ({eventLog.length} events)</summary>
        <div class="mt-2 max-h-48 overflow-y-auto glass p-3 font-mono space-y-1">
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
