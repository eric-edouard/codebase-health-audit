import { useEffect, useRef, useState } from "preact/hooks";
import { partialUsage } from "../../../src/core/coverage";
import type { Grade } from "../../../src/core/grades";
import { type CellLive, initialLiveState, type JobLive } from "../../../src/shared/live-progress";
import { formatCostUsd, formatTokens, runLimitUrl } from "../../../src/shared/policy";
import type { AuditEvent } from "../../../src/shared/types";
import { clauseTextClass, gradeBadgeClass } from "../styles";
import { groupRows } from "./criterionGrid";
import { Explorer, Pairs, Panels, useWorkspace } from "./Explorer";
import { type ExecutionJob, executionJobs } from "./executionJobs";
import { LiveCellModal, liveStatusLabel, ScorerStatusPills } from "./LiveCellModal";
import { Diagnostics, duration, Progress } from "./LiveHeader";
import { followRun } from "./liveStream";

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
  Ungraded: "?",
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

function Votes({ votes }: { votes: NonNullable<CellLive["votes"]> }) {
  const checks = new Set([...Object.keys(votes.a ?? {}), ...Object.keys(votes.b ?? {})]);
  return (
    <div class="vote-table">
      <span>Check</span>
      <span>Slot A</span>
      <span>Slot B</span>
      {[...checks].map((id) => (
        <div key={id} class="contents">
          <span>{id}</span>
          {(["a", "b"] as const).map((slot) => {
            const value = votes[slot]?.[id];
            return (
              <span key={slot}>
                {value === undefined ? "No vote" : value === null ? "Open" : value ? "Yes" : "No"}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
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
          <div class="text-xs font-medium">{cell.detail ?? cell.criterionId}</div>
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
      {cell.votes && <Votes votes={cell.votes} />}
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

type LiveState = ReturnType<typeof initialLiveState>;

function ActiveJobsSection({
  jobList,
  nowMs,
  highlightedKeys,
}: {
  jobList: ExecutionJob[];
  nowMs: number;
  highlightedKeys: ReadonlySet<string>;
}) {
  if (jobList.length === 0) return null;
  return (
    <section class="space-y-3">
      <h2 class="section-label">Jobs</h2>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {jobList.map((j) => {
          const running = j.status === "running" || j.status === "retrying";
          const highlighted = highlightedKeys.has(j.key);
          return (
            <div
              key={j.key}
              id={`job-${j.key}`}
              class={`glass p-4 space-y-3 scroll-mt-6 transition-shadow duration-300 ${
                highlighted ? "ring-2 ring-live-500" : ""
              }`}
            >
              <div class="flex flex-wrap items-center justify-between gap-3">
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
                  {j.expectedMs && ` · Estimated ${duration(j.expectedMs)}`}
                </p>
              )}
              {j.usage && (
                <div class="text-[11px] font-mono text-[var(--fg-muted)]">
                  {j.usage.incomplete && "Partial · "}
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
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {toolList.map((t, i) => (
          <div key={t.tool} style={{ "--i": i }} class="glass p-4 space-y-1.5 animate-enter">
            <div class="flex items-center justify-between">
              <span class="font-medium text-sm">{t.tool}</span>
              <span
                class={`text-xs font-mono text-[var(--fg-muted)] ${t.status === "running" ? "animate-breathe" : ""}`}
              >
                {t.status === "running"
                  ? "running…"
                  : t.status !== "done"
                    ? t.status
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
          Effective limit {limit ?? "unlimited"} {state.reason && `(${state.reason})`}
          {backoffUntil && backoffUntil > nowMs ? ` · Paused for ${duration(backoffUntil - nowMs)}` : ""}
          {" · "}Applied setting {requested ?? "auto"}{" "}
          {pending !== undefined && ` · Requested ${pending ?? "auto"}, awaiting worker`}
        </p>
        {error && <p role="alert">{error}</p>}
      </div>
      <fieldset disabled={disabled || sending} class="flex gap-2">
        <input
          aria-label={`${provider} maximum concurrent calls`}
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
  const { panel, selectPanel, pickJob, setQueue } = useWorkspace();
  const [{ live, evidence }, update] = useState({ live: initialLiveState(), evidence: [] as AuditEvent[] });
  const [connection, setConnection] = useState("Connecting…");
  const callback = useRef(onRun);
  callback.current = onRun;
  useEffect(
    () =>
      followRun(
        repoSlug,
        runId,
        (live, evidence) => update({ live, evidence }),
        setConnection,
        (id, done) => callback.current(id, done),
      ),
    [repoSlug, runId],
  );
  const [clock, setNowMs] = useState(() => Date.now());
  const [highlightedKeys, setHighlightedKeys] = useState<Set<string>>(() => new Set());
  const highlightTimerRef = useRef<number | null>(null);

  useEffect(() => () => clearTimeout(highlightTimerRef.current ?? undefined), []);
  const focusJobs = (primaryKey: string, keys: string[]) => {
    pickJob(primaryKey);
    setQueue("All");
    selectPanel("Execution");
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
  const { cells, jobs } = live;
  const cellList = Object.values(cells);
  const graded = cellList.filter((c) => c.grade).length;

  const jobList = Object.values(jobs);
  const selectedCell = selectedCellId ? cells[selectedCellId] : undefined;

  return (
    <div class="audit-page">
      <div class="run-summary">
        <h1>
          {repoSlug} · {live.terminal ?? live.phase}
        </h1>
        <span>
          {connection} · {live.resolvedRunId ?? runId}
        </span>
        <strong>
          {graded} / {cellList.length} graded
        </strong>
        <button type="button" onClick={() => selectPanel("Execution")}>
          {jobList.filter((j) => j.status === "done").length} / {jobList.length} recorded calls done ·{" "}
          {jobList.filter((j) => j.status === "failed").length} failed
        </button>
      </div>
      <Progress events={evidence} live={live} nowMs={nowMs} />
      {live.runError && <p role="alert">{live.runError}</p>}
      <Panels panel={panel} select={selectPanel} />
      {panel === "Explorer" && (
        <LiveExplorer live={live} nowMs={nowMs} onSelectCell={onSelectCell} focusJobs={focusJobs} />
      )}
      {panel === "Improvements" && <Attention cellList={cellList} onSelectCell={onSelectCell} />}
      {panel === "Execution" && (
        <Execution
          repoSlug={repoSlug}
          runId={runId}
          live={live}
          evidence={evidence}
          nowMs={nowMs}
          controls={controls && connection === "Connected"}
          highlightedKeys={highlightedKeys}
        />
      )}
      {selectedCell && (
        <LiveCellModal
          cell={selectedCell}
          stateBadgeClass={liveTone(selectedCell)}
          areaJobs={jobsOfArea(jobList, selectedCell.area)}
          models={live.models}
          activeSlots={live.activeSlots}
          expectedChunks={live.chunksByArea[selectedCell.area] ?? 1}
          nowMs={nowMs}
          cellEvents={evidence}
          onFocusJobs={focusJobs}
          onClose={() => onSelectCell(null)}
        />
      )}
    </div>
  );
}

export function Execution({
  repoSlug,
  runId,
  live,
  nowMs,
  controls,
  evidence,
  highlightedKeys = new Set<string>(),
  partial = false,
}: Pick<LiveRunViewProps, "repoSlug" | "runId" | "controls"> & {
  live: LiveState;
  nowMs: number;
  evidence: AuditEvent[];
  highlightedKeys?: Set<string>;
  partial?: boolean;
}) {
  const { tools, eventLog } = live;
  const toolList = Object.values(tools).sort(
    (a, b) => Number(b.status === "failed") - Number(a.status === "failed"),
  );
  const jobList = executionJobs(live, evidence);
  const providers = Object.values(live.providers);
  const { queue, setQueue, job, pickJob } = useWorkspace();
  const [hover, preview] = useState("");
  const failed = jobList.filter((j) => j.status === "failed");
  const pending = jobList.filter(
    (j) => j.status === "queued" || j.status === "running" || j.status === "retrying",
  );
  const completed = jobList.filter((j) => j.status === "done");
  const groups = {
    All: [...failed, ...pending, ...completed],
    Pending: pending,
    Failed: failed,
    Checkers: jobList.filter((j) => j.kind === "checker"),
  };
  const visible = groups[queue as keyof typeof groups] ?? groups.All;
  const selected = visible.find((j) => j.key === job) ?? visible.find((j) => j.key === hover) ?? visible[0];
  const incomplete = partial || !!live.usage?.incomplete || partialUsage(evidence);
  return (
    <div class="execution">
      <div class="space-y-3 min-w-0">
        <div class="facets">
          {Object.entries(groups).map(([name, list]) => (
            <button
              type="button"
              key={name}
              aria-pressed={queue === name}
              onClick={() => {
                setQueue(name);
                pickJob("");
                preview("");
              }}
            >
              {name} ({list.length})
            </button>
          ))}
        </div>
        {failed.length > 0 && (
          <p role="status">
            {failed.length} failed · {failed[0]?.key} · {failed[0]?.detail}
          </p>
        )}
        {selected && (
          <div class="job-preview">
            <button
              type="button"
              class="float-right"
              aria-pressed={!!job}
              onClick={() => pickJob(job ? "" : selected.key)}
            >
              {job ? "Unpin" : "Pin"}
            </button>
            <strong>
              {selected.key} · {selected.status}
            </strong>
            <p>
              {selected.model} · {selected.detail}
            </p>
            {selected.durationMs != null && duration(selected.durationMs)}
          </div>
        )}
        <Pairs
          jobs={visible}
          selected={selected?.key}
          preview={preview}
          focus={(key) => {
            preview(key);
            pickJob(job === key ? "" : key);
          }}
        />
        <div class="job-list">
          <ActiveJobsSection jobList={visible} nowMs={nowMs} highlightedKeys={highlightedKeys} />
        </div>
      </div>
      <div class="space-y-3 min-w-0">
        {incomplete && <p role="status">Partial usage · recorded totals may exclude calls.</p>}
        <Diagnostics live={live} nowMs={nowMs} partial={incomplete} />
        <details open>
          <summary>Calls by model and account</summary>
          {Array.from(
            groupRows(jobList, (j) => j.model || "Unknown model"),
            ([model, list]) => (
              <p class="text-sm" key={model}>
                {model} · {list.length} calls · {list.filter((j) => j.status === "failed").length} failed
              </p>
            ),
          )}
        </details>
        {providers.map((state) => (
          <ProviderLimit
            key={state.provider}
            state={state}
            nowMs={nowMs}
            disabled={
              !controls ||
              !!live.terminal ||
              runId === "latest" ||
              !["scoring", "checking"].includes(live.phase)
            }
            url={runLimitUrl(repoSlug, runId)}
          />
        ))}
        {!providers.length && (
          <p class="muted text-sm">
            Limits require a worker reporting provider queues during scoring or checking.
          </p>
        )}
        <StaticToolsSection toolList={toolList} />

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
      </div>
    </div>
  );
}
function Attention({
  cellList,
  onSelectCell,
}: {
  cellList: CellLive[];
  onSelectCell: LiveRunViewProps["onSelectCell"];
}) {
  return (
    <section>
      <h2>Checks needing attention</h2>
      <p class="muted">Provisional results can change. Fix batches appear after settlement.</p>
      {cellList
        .filter(
          (c) =>
            c.clauses?.some((q) => q.status === "disputed" || q.status === "fail") || c.state === "failed",
        )
        .map((c) => (
          <button
            type="button"
            class="audit-row"
            key={c.criterionId}
            onClick={() => onSelectCell(c.criterionId)}
          >
            {c.criterionId} · {c.grade ?? c.provisionalGrade ?? "Unresolved"}
          </button>
        ))}
    </section>
  );
}
function LiveExplorer({
  live,
  nowMs,
  onSelectCell,
  focusJobs,
}: {
  live: LiveState;
  nowMs: number;
  onSelectCell: LiveRunViewProps["onSelectCell"];
  focusJobs: (id: string, keys: string[]) => void;
}) {
  const cellList = Object.values(live.cells),
    jobList = Object.values(live.jobs);
  return (
    <Explorer
      open={onSelectCell}
      tiles={cellList.map((cell) => {
        const areaJobs = jobsOfArea(jobList, cell.area);
        const expected = live.chunksByArea[cell.area] ?? 1;
        const args = [cell, areaJobs, expected, live.models, live.activeSlots] as const;
        return {
          id: cell.criterionId,
          area: cell.area,
          angle: cell.angle,
          question: cell.detail ?? "",
          label: tileLabel(...args) || "·",
          checks: cell.clauses ?? [],
          status: liveStatusLabel(...args),
          provisional: !!cell.provisionalGrade && !cell.grade,
          disputed: cell.clauses?.some((c) => c.status === "disputed"),
          preview: (
            <LiveCellPreview
              cell={cell}
              areaJobs={areaJobs}
              models={live.models}
              activeSlots={live.activeSlots}
              expectedChunks={expected}
              nowMs={nowMs}
              onFocusJobs={focusJobs}
            />
          ),
        };
      })}
    />
  );
}
