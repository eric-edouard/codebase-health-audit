import { useEffect, useRef, useState } from "preact/hooks";
import type { Grade } from "../../../src/core/schemas";
import { formatCostUsd, formatTokens } from "../../../src/shared/policy";
import type { AuditEvent } from "../../../src/shared/types";
import { clauseDotClass, gradeBadgeClass } from "../styles";
import { type CellLive, type JobLive, LiveCellModal } from "./LiveCellModal";
import { LiveHeader, ProgressBar } from "./LiveHeader";
import { applyLiveEvent, initialLiveState } from "./liveEvents";
import { GradeTile, MatrixTableShell } from "./MatrixTableShell";

interface LiveRunViewProps {
  repoSlug: string;
  runId: string;
  streamUrl: string;
  selectedCellId: string | null;
  onSelectCell: (criterionId: string | null) => void;
  onFinished: (resolvedRunId?: string) => void;
}

/** Live cell tones; active/provisional cells use a moving shimmer overlay (::after) over their flat fill. */
const CELL_STATE_STYLE: Record<string, string> = {
  queued: "bg-stone-200/60 text-[var(--fg-muted)] dark:bg-stone-800/70",
  "static-running": "bg-stone-200/80 text-[var(--fg-muted)] dark:bg-stone-800 live-shimmer",
  "static-pass": "bg-good-100 text-good-800 dark:bg-good-500/20 dark:text-good-300",
  "static-fail": "bg-bad-600/15 text-bad-700 dark:text-bad-300",
  "scorer-a": "bg-stone-200/90 text-[var(--fg)] dark:bg-stone-800 live-shimmer",
  "scorer-b": "bg-stone-200/90 text-[var(--fg)] dark:bg-stone-800 live-shimmer",
  "cross-checking": "bg-warn-100 text-warn-800 dark:bg-warn-500/25 dark:text-warn-200 live-shimmer",
  settled: "bg-stone-200/60 dark:bg-stone-800/70",
  failed: "bg-bad-600/15 text-bad-700 dark:text-bad-300",
};

const STATE_GLYPH: Record<string, string> = {
  "scorer-a": "A",
  "scorer-b": "B",
  "cross-checking": "⇄",
  failed: "?",
};

function liveTone(cell: CellLive): string {
  if (cell.grade) return gradeBadgeClass(cell.grade as Grade);
  if (cell.provisionalGrade)
    return `${gradeBadgeClass(cell.provisionalGrade as Grade)} opacity-75 live-shimmer`;
  return CELL_STATE_STYLE[cell.state] ?? "";
}

function clauseStatusTone(status: string): string {
  if (status === "pass") return "text-good-600 dark:text-good-400";
  if (status === "fail") return "text-bad-600 dark:text-bad-400";
  if (status === "disputed") return "text-warn-600 dark:text-warn-400";
  return "text-[var(--fg-muted)]";
}

function LiveCellPreview({ cell, areaJobs }: { cell: CellLive; areaJobs: JobLive[] }) {
  const badgeTone = cell.grade
    ? gradeBadgeClass(cell.grade as Grade)
    : cell.provisionalGrade
      ? `${gradeBadgeClass(cell.provisionalGrade as Grade)} opacity-75`
      : (CELL_STATE_STYLE[cell.state] ?? "");
  return (
    <div class="space-y-2.5">
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <div class="text-[11px] font-medium text-[var(--fg-muted)]">
            {cell.area} · {cell.angle}
          </div>
          <div class="text-xs font-mono font-medium truncate">{cell.criterionId}</div>
        </div>
        <span class={`px-2 py-0.5 text-xs font-semibold tabular-nums shrink-0 ${badgeTone}`}>
          {cell.grade ?? (cell.provisionalGrade ? `${cell.provisionalGrade}*` : cell.state)}
        </span>
      </div>
      {cell.clauses && cell.clauses.length > 0 && (
        <div class="space-y-1">
          {cell.clauses.map((cl) => (
            <div
              key={cl.id}
              class="flex items-center justify-between gap-2 bg-stone-100/80 dark:bg-stone-800/60 px-2.5 py-1 text-[11px] font-mono"
            >
              <span class="truncate">
                <span class="text-[var(--fg-muted)] mr-1.5">[{cl.tier}]</span>
                {cl.id}
              </span>
              <span class={`shrink-0 ${clauseStatusTone(cl.status)}`}>{cl.status}</span>
            </div>
          ))}
        </div>
      )}
      {areaJobs.length > 0 && (
        <div class="space-y-1 pt-1 border-t border-stone-200/70 dark:border-stone-800">
          {areaJobs.slice(0, 3).map((j) => (
            <div key={j.key} class="flex items-center justify-between gap-2 text-[11px] font-mono">
              <span class="truncate text-[var(--fg-muted)]">{j.model}</span>
              <span class="shrink-0 text-[var(--fg)]">{j.status}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function LiveMatrixSection({
  areas,
  angles,
  cellList,
  jobList,
  onSelectCell,
}: {
  areas: string[];
  angles: string[];
  cellList: CellLive[];
  jobList: JobLive[];
  onSelectCell: (id: string) => void;
}) {
  return (
    <section class="space-y-2 animate-enter">
      <div class="flex items-center justify-between gap-2 section-label">
        <span>Live Matrix</span>
        <span class="text-xs font-normal">Hover to preview · click for full live log</span>
      </div>
      <MatrixTableShell
        areas={areas}
        angles={angles}
        renderCell={(area, angle) => {
          const cell = cellList.find((c) => c.area === area && c.angle === angle);
          if (!cell) return null;
          const areaJobs = jobList.filter(
            (j) => j.key.startsWith(`${cell.area}:`) || j.key.startsWith(`${cell.area}-`),
          );
          return (
            <GradeTile
              cellId={cell.criterionId}
              label={
                cell.grade ??
                (cell.provisionalGrade ? `${cell.provisionalGrade}*` : (STATE_GLYPH[cell.state] ?? ""))
              }
              tone={liveTone(cell)}
              settleKey={`${cell.state}:${cell.grade ?? cell.provisionalGrade ?? ""}`}
              ariaLabel={`${cell.area} ${cell.angle}: ${cell.grade ?? cell.provisionalGrade ?? cell.state}`}
              title={`${cell.area} · ${cell.angle}`}
              dots={(cell.clauses ?? []).map((cl) => ({
                id: cl.id,
                title: `${cl.tier}: ${cl.id} (${cl.status})`,
                class:
                  cl.status === "disputed"
                    ? "bg-warn-500 animate-breathe"
                    : cl.status === "running"
                      ? "bg-live-400 animate-breathe"
                      : clauseDotClass(cl.status),
              }))}
              preview={<LiveCellPreview cell={cell} areaJobs={areaJobs} />}
              onSelect={() => onSelectCell(cell.criterionId)}
            />
          );
        }}
      />
    </section>
  );
}

type LiveState = ReturnType<typeof initialLiveState>;

function ActiveJobsSection({ jobList, nowMs }: { jobList: JobLive[]; nowMs: number }) {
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
                <span
                  class={`text-xs font-mono shrink-0 text-stone-600 dark:text-stone-400 ${
                    running ? "animate-breathe" : ""
                  }`}
                >
                  {j.status}
                </span>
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
                  {formatTokens(j.usage.outputTokens)} out{" "}
                  <span class="opacity-65">· {formatCostUsd(j.usage.costUsd, j.usage.estimated)}</span>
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
              <span
                class={`text-xs font-mono text-[var(--fg-muted)] ${t.status === "running" ? "animate-breathe" : ""}`}
              >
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
  const resolvedIdRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (live.terminal) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [live.terminal]);

  useEffect(() => {
    setLive(initialLiveState());
    resolvedIdRef.current = undefined;
    const es = new EventSource(streamUrl);
    es.onmessage = (msg) => {
      const ev = JSON.parse(msg.data) as AuditEvent;
      if (ev.type === "run.started") resolvedIdRef.current = ev.runId;
      setLive((prev) => applyLiveEvent(prev, ev));
      if (ev.type === "run.done") {
        es.close();
        setTimeout(() => finishedRef.current(resolvedIdRef.current), 800);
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

  const { tools, cells, jobs, eventLog } = live;
  const cellList = Object.values(cells);
  const areas = [...new Set(cellList.map((c) => c.area))];
  const angles = [...new Set(cellList.map((c) => c.angle))];
  const toolList = Object.values(tools);
  const jobList = Object.values(jobs);
  const selectedCell = selectedCellId ? cells[selectedCellId] : undefined;

  return (
    <div class="max-w-6xl mx-auto pt-3 pb-12 px-6 lg:px-10 space-y-6">
      <LiveHeader repoSlug={repoSlug} runId={runId} live={live} nowMs={nowMs} />

      {areas.length > 0 && (
        <LiveMatrixSection
          areas={areas}
          angles={angles}
          cellList={cellList}
          jobList={jobList}
          onSelectCell={onSelectCell}
        />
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
          stateBadgeClass={liveTone(selectedCell)}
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
