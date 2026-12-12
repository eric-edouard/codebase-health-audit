import { useEffect, useRef, useState } from "preact/hooks";
import type { Grade } from "../../../src/core/grades";
import { type CellLive, initialLiveState, type JobLive } from "../../../src/shared/live-progress";
import { formatCostUsd, formatTokens, runStreamUrl } from "../../../src/shared/policy";
import { clauseDotClass, clauseTextClass, gradeBadgeClass } from "../styles";
import { LiveCellModal, liveStatusLabel, ScorerStatusPills } from "./LiveCellModal";
import { duration, LiveHeader } from "./LiveHeader";
import { followRun } from "./liveStream";
import { GradeTile, MatrixSkeleton, MatrixTableShell } from "./MatrixTableShell";

interface LiveRunViewProps {
  repoSlug: string;
  runId: string;
  controls: boolean;
  selectedCellId: string | null;
  onSelectCell: (criterionId: string | null) => void;
  onRun: (id: string, done: boolean) => void;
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

function liveTone(cell: CellLive): string {
  if (cell.grade) return gradeBadgeClass(cell.grade as Grade);
  if (cell.provisionalGrade)
    return `${gradeBadgeClass(cell.provisionalGrade as Grade)} opacity-55 live-shimmer`;
  return CELL_STATE_STYLE[cell.state] ?? "";
}

const TILE_GLYPH: Record<string, string> = {
  "Cross-checking": "⇄",
  Failed: "!",
  Scored: "✓",
  Scoring: "···",
};

function tileLabel(
  cell: CellLive,
  areaJobs: JobLive[],
  expectedChunks: number,
  models: LiveState["models"],
  activeSlots: LiveState["activeSlots"],
) {
  return (
    cell.grade ??
    cell.provisionalGrade ??
    TILE_GLYPH[liveStatusLabel(cell, areaJobs, expectedChunks, models, activeSlots)] ??
    ""
  );
}

function jobsOfArea(jobList: JobLive[], area: string): JobLive[] {
  return jobList.filter((j) => j.area === area);
}

function LiveCellPreview({
  cell,
  areaJobs,
  models,
  activeSlots,
  expectedChunks,
  nowMs,
  onFocusJobs,
}: {
  cell: CellLive;
  areaJobs: JobLive[];
  models: LiveState["models"];
  activeSlots: LiveState["activeSlots"];
  expectedChunks: number;
  nowMs: number;
  onFocusJobs: (primaryKey: string, highlightKeys: string[]) => void;
}) {
  return (
    <div class="space-y-2.5">
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <div class="text-[11px] font-medium text-[var(--fg-muted)]">
            {cell.area} · {cell.angle}
          </div>
          <div class="text-xs font-mono font-medium truncate">{cell.criterionId}</div>
        </div>
        <span class={`px-2 py-0.5 text-xs font-semibold tabular-nums shrink-0 ${liveTone(cell)}`}>
          {liveStatusLabel(cell, areaJobs, expectedChunks, models, activeSlots)}
        </span>
      </div>
      <ScorerStatusPills
        areaJobs={areaJobs}
        models={models}
        activeSlots={activeSlots}
        expectedChunks={expectedChunks}
        nowMs={nowMs}
        onFocusJobs={onFocusJobs}
      />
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
              <span class={`shrink-0 ${clauseTextClass(cl.status)}`}>{cl.status}</span>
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
  models,
  activeSlots,
  chunksByArea,
  nowMs,
  onSelectCell,
  onFocusJobs,
}: {
  areas: string[];
  angles: string[];
  cellList: CellLive[];
  jobList: JobLive[];
  models: LiveState["models"];
  activeSlots: LiveState["activeSlots"];
  chunksByArea: Record<string, number>;
  nowMs: number;
  onSelectCell: (id: string) => void;
  onFocusJobs: (primaryKey: string, highlightKeys: string[]) => void;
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
          const areaJobs = jobsOfArea(jobList, cell.area);
          const expectedChunks = chunksByArea[cell.area] ?? 1;
          return (
            <GradeTile
              cellId={cell.criterionId}
              label={tileLabel(cell, areaJobs, expectedChunks, models, activeSlots)}
              tone={liveTone(cell)}
              settleKey={`${cell.state}:${cell.grade ?? cell.provisionalGrade ?? ""}`}
              ariaLabel={`${cell.area} ${cell.angle}: ${liveStatusLabel(cell, areaJobs, expectedChunks, models, activeSlots)}`}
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
              preview={
                <LiveCellPreview
                  cell={cell}
                  areaJobs={areaJobs}
                  models={models}
                  activeSlots={activeSlots}
                  expectedChunks={expectedChunks}
                  nowMs={nowMs}
                  onFocusJobs={onFocusJobs}
                />
              }
              onSelect={() => onSelectCell(cell.criterionId)}
            />
          );
        }}
      />
    </section>
  );
}

type LiveState = ReturnType<typeof initialLiveState>;

function ActiveJobsSection({
  jobList,
  nowMs,
  highlightedKeys,
}: {
  jobList: JobLive[];
  nowMs: number;
  highlightedKeys: ReadonlySet<string>;
}) {
  if (jobList.length === 0) return null;
  return (
    <section class="space-y-3">
      <h2 class="section-label">Jobs</h2>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {jobList.map((j, i) => {
          const running = j.status === "running" || j.status === "retrying";
          const highlighted = highlightedKeys.has(j.key);
          return (
            <div
              key={j.key}
              id={`job-${j.key}`}
              style={{ "--i": i }}
              class={`glass p-4 space-y-3 animate-enter scroll-mt-6 transition-shadow duration-300 ${
                highlighted ? "ring-2 ring-live-500" : ""
              }`}
            >
              <div class="flex items-center justify-between gap-3">
                <div class="min-w-0">
                  <div class="text-sm font-medium">
                    {j.key} <span class="text-xs font-normal text-[var(--fg-muted)]">({j.model})</span>
                  </div>
                  <div class="text-xs text-[var(--fg-muted)]">{j.detail}</div>
                </div>
                <span
                  class={`text-xs font-mono shrink-0 text-stone-600 dark:text-stone-400 ${
                    running ? "font-semibold" : ""
                  }`}
                >
                  {j.status === "failed" ? "failed · usage unverified" : j.status}
                </span>
              </div>
              {running && j.startedAtMs && (
                <p class="text-xs">
                  Elapsed {duration(nowMs - j.startedAtMs)}{" "}
                  {j.expectedMs && " · Estimated " + duration(j.expectedMs)}
                </p>
              )}
              {j.status === "done" && j.usage && (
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

function ProviderLimit({
  state,
  disabled,
  url,
  nowMs,
}: {
  state: LiveState["providers"][string];
  disabled: boolean;
  url: string;
  nowMs: number;
}) {
  const [value, setValue] = useState("");
  const [pending, setPending] = useState<number | null>();
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const { provider, requested, limit, backoffUntil } = state;
  useEffect(() => {
    if (pending === requested) setPending(undefined);
  }, [pending, requested]);
  async function request(next: number | null) {
    setSending(true);
    setError("");
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, limit: next }),
      });
      if (response.status !== 202) throw Error((await response.json()).error || "Request refused");
      setPending(next);
    } catch (err) {
      setError(String(err));
    } finally {
      setSending(false);
    }
  }
  return (
    <div class="audit-row">
      <div>
        <strong>{provider}</strong> · {state.active} active · {state.queued} queued
        <p aria-live="polite">
          Effective limit {limit ?? "unlimited"} {state.reason && "(" + state.reason + ")"}
          {backoffUntil && backoffUntil > nowMs ? " · Paused for " + duration(backoffUntil - nowMs) : ""}
          {" · "}Applied setting {requested ?? "auto"}{" "}
          {pending !== undefined && " · Requested " + (pending ?? "auto") + ", awaiting worker"}
        </p>
        {error && <p role="alert">{error}</p>}
      </div>
      <fieldset disabled={disabled || sending} class="flex gap-2">
        <input
          aria-label={provider + " maximum concurrent calls"}
          type="number"
          min="1"
          placeholder="Limit"
          class="w-20"
          value={value}
          onInput={(e) => setValue(e.currentTarget.value)}
        />
        <button
          type="button"
          disabled={!Number.isSafeInteger(Number(value)) || Number(value) < 1}
          onClick={() => void request(Number(value))}
        >
          Apply
        </button>
        <button type="button" onClick={() => void request(null)}>
          Auto
        </button>
      </fieldset>
    </div>
  );
}

export function LiveRunView({
  repoSlug,
  runId,
  controls,
  selectedCellId,
  onSelectCell,
  onRun,
}: LiveRunViewProps) {
  const [live, setLive] = useState(initialLiveState);
  const [connection, setConnection] = useState("Connecting…");
  const callback = useRef(onRun);
  callback.current = onRun;
  useEffect(
    () => followRun(repoSlug, runId, setLive, setConnection, (id, done) => callback.current(id, done)),
    [repoSlug, runId],
  );
  const [clock, setNowMs] = useState(() => Date.now());
  const [highlightedKeys, setHighlightedKeys] = useState<Set<string>>(() => new Set());
  const highlightTimerRef = useRef<number | null>(null);

  useEffect(() => () => clearTimeout(highlightTimerRef.current ?? undefined), []);
  const focusJobs = (primaryKey: string, keys: string[]) => {
    onSelectCell(null);
    setHighlightedKeys(new Set(keys));
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => setHighlightedKeys(new Set()), 2600);
    requestAnimationFrame(() => {
      document.getElementById(`job-${primaryKey}`)?.scrollIntoView({ block: "center" });
    });
  };

  useEffect(() => {
    if (live.terminal) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [live.terminal]);

  const nowMs = live.terminal && live.lastEventAt ? Date.parse(live.lastEventAt) : clock;
  const { tools, cells, jobs, eventLog } = live;
  const toolList = Object.values(tools);
  const jobList = Object.values(jobs);
  const current = jobList.filter((j) => j.status !== "done" || highlightedKeys.has(j.key));
  const completed = jobList.filter((j) => j.status === "done" && !highlightedKeys.has(j.key));
  const providers = Object.values(live.providers);
  const selectedCell = selectedCellId ? cells[selectedCellId] : undefined;

  return (
    <div class="max-w-6xl mx-auto pt-3 pb-12 px-4 lg:px-10 space-y-6">
      <LiveHeader repoSlug={repoSlug} runId={runId} live={live} nowMs={nowMs} connection={connection} />
      {providers.map((state) => (
        <ProviderLimit
          key={state.provider}
          state={state}
          nowMs={nowMs}
          disabled={
            !controls ||
            connection !== "Connected" ||
            runId === "latest" ||
            !["scoring", "checking"].includes(live.phase)
          }
          url={runStreamUrl(repoSlug, runId).replace(/stream$/, "limit")}
        />
      ))}
      {!providers.length && (
        <p class="muted text-sm">
          Limits require a worker reporting provider queues during scoring or checking.
        </p>
      )}
      <ActiveJobsSection jobList={current} nowMs={nowMs} highlightedKeys={highlightedKeys} />
      {completed.length > 0 && (
        <details>
          <summary>Completed jobs ({completed.length})</summary>
          <ActiveJobsSection jobList={completed} nowMs={nowMs} highlightedKeys={highlightedKeys} />
        </details>
      )}
      <StaticToolsSection toolList={toolList} />
      <Matrix live={live} nowMs={nowMs} onSelectCell={onSelectCell} focusJobs={focusJobs} />
      <details class="text-xs text-[var(--fg-muted)]">
        <summary class="cursor-pointer select-none">Recent activity ({eventLog.length} events)</summary>
        <div class="mt-2 max-h-48 overflow-y-auto glass p-3 font-mono space-y-1">
          {eventLog.map((e, i) => (
            <div key={`${e.at}-${i}`} class="break-all">
              {e.at.slice(11, 19)} {e.type} {JSON.stringify(e)}
            </div>
          ))}
        </div>
      </details>

      {selectedCell && (
        <LiveCellModal
          cell={selectedCell}
          stateBadgeClass={liveTone(selectedCell)}
          areaJobs={jobsOfArea(jobList, selectedCell.area)}
          models={live.models}
          activeSlots={live.activeSlots}
          expectedChunks={live.chunksByArea[selectedCell.area] ?? 1}
          nowMs={nowMs}
          cellEvents={eventLog.filter(
            (e) =>
              ("criterionId" in e && e.criterionId === selectedCell.criterionId) ||
              ("area" in e && e.area === selectedCell.area),
          )}
          onFocusJobs={focusJobs}
          onClose={() => onSelectCell(null)}
        />
      )}
    </div>
  );
}
function Matrix({
  live,
  nowMs,
  onSelectCell,
  focusJobs,
}: {
  live: LiveState;
  nowMs: number;
  onSelectCell: LiveRunViewProps["onSelectCell"];
  focusJobs: (primaryKey: string, keys: string[]) => void;
}) {
  const { cells, jobs } = live;
  const jobList = Object.values(jobs);
  const cellList = Object.values(cells);
  const areas = [...new Set(cellList.map((c) => c.area))];
  const angles = [...new Set(cellList.map((c) => c.angle))];
  return (
    <details>
      <summary>Live matrix ({cellList.length})</summary>
      <p class="muted text-sm">
        ··· scoring · ⇄ checking · ✓ scored · ! failed · faded grades are provisional
      </p>
      <div class="md:hidden">
        {cellList.map((c) => (
          <button
            type="button"
            key={c.criterionId}
            class="audit-row"
            onClick={() => onSelectCell(c.criterionId)}
          >
            {c.area} / {c.angle}{" "}
            <strong>
              {c.grade ??
                liveStatusLabel(
                  c,
                  jobsOfArea(jobList, c.area),
                  live.chunksByArea[c.area] ?? 1,
                  live.models,
                  live.activeSlots,
                )}
            </strong>
          </button>
        ))}
      </div>
      <div class="hidden md:block">
        {areas.length > 0 ? (
          <LiveMatrixSection
            areas={areas}
            angles={angles}
            cellList={cellList}
            jobList={jobList}
            models={live.models}
            activeSlots={live.activeSlots}
            chunksByArea={live.chunksByArea}
            nowMs={nowMs}
            onSelectCell={onSelectCell}
            onFocusJobs={focusJobs}
          />
        ) : (
          !live.runError && <MatrixSkeleton label="Waiting for checks…" />
        )}
      </div>
    </details>
  );
}
