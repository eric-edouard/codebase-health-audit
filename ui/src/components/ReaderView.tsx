import { useEffect, useMemo, useState } from "preact/hooks";
import type { FixPacket, MergedCriterion, StoredScoreboard } from "../../../src/core/scoreboard-schema";
import { applyLiveEvent, initialLiveState, scorerLabel } from "../../../src/shared/live-progress";
import { formatCostUsd, formatFixPacketMarkdown, formatTokens, shortDate } from "../../../src/shared/policy";
import type { RunComparison, RunDetail, RunListEntry } from "../../../src/shared/types";
import { clauseLabel, clauseTextClass, gradeBadgeClass } from "../styles";
import { BroadReadSection } from "./BroadReadSection";
import { CellModal } from "./CellModal";
import { coverage, missingReason } from "./coverage";
import { Explorer, Pairs, type Panel, Panels } from "./Explorer";
import { RunTimeline } from "./RunTimeline";
import { useRunDetail } from "./runDetailCache";

interface ReaderViewProps {
  runs: RunListEntry[];
  selectedRun: RunListEntry;
  selectedCellId: string | null;
  onSelectCell: (criterionId: string | null) => void;
  onSelectRun: (run: RunListEntry) => void;
}

function ReaderCellPreview({ c, models }: { c: MergedCriterion; models?: StoredScoreboard["models"] }) {
  const checkEntries = Object.entries(c.checks);
  return (
    <div class="space-y-2.5">
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <div class="text-[11px] font-medium text-[var(--fg-muted)]">
            {c.area} · {c.angle}
            {c.trend === "carried" ? " · carried" : ""}
          </div>
          <div class="text-xs font-medium leading-snug">{c.question}</div>
        </div>
        <span
          class={`w-7 h-7 inline-flex items-center justify-center text-sm font-semibold shrink-0 ${gradeBadgeClass(c.grade)}`}
        >
          {c.grade ?? "?"}
        </span>
      </div>
      {checkEntries.length > 0 && (
        <div class="vote-table">
          <span>Check</span>
          <span>Slot A</span>
          <span>Slot B</span>
          <span>Final</span>
        </div>
      )}
      {checkEntries.length > 0 ? (
        <div class="space-y-1">
          {checkEntries.map(([id, passed]) => (
            <div key={id} class="vote-table">
              <span title={id} class="truncate">
                {id}
              </span>
              {[c.a, c.b].map((slot, i) => (
                <span key={i}>{slot ? clauseLabel(slot.answers[id] ?? null) : "·"}</span>
              ))}
              <span class={`shrink-0 ${clauseTextClass(passed)}`}>{clauseLabel(passed)}</span>
            </div>
          ))}
        </div>
      ) : (
        <div class="bg-stone-100/80 dark:bg-stone-800/60 px-2.5 py-1.5 text-[11px] text-[var(--fg-muted)]">
          {c.measured ? (
            <span class="font-mono text-[var(--fg)]">Measured: {c.measured.value}</span>
          ) : (
            "Deterministic measured check"
          )}
        </div>
      )}
      {(c.a || c.b) && (
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 border-t border-stone-200/70 dark:border-stone-800 text-[11px] font-mono text-[var(--fg-muted)]">
          {c.a && (
            <span>
              {scorerLabel("A", models?.scorerA)}: {c.a.grade ?? "—"}
            </span>
          )}
          {c.b && (
            <span>
              {scorerLabel("B", models?.scorerB)}: {c.b.grade ?? "—"}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function SavedCalls({ detail }: { detail: RunDetail }) {
  const jobs = useMemo(
    () => Object.values((detail.events ?? []).reduce(applyLiveEvent, initialLiveState()).jobs),
    [detail],
  );
  const [id, select] = useState("");
  const selected = jobs.find((j) => j.key === id) ?? jobs.find((j) => j.status === "failed") ?? jobs[0];
  return (
    <>
      <Pairs jobs={jobs} focus={select} />
      {selected && (
        <p role="status" class="text-sm break-words">
          {selected.key} · {selected.model} · {selected.status} · {selected.detail}
        </p>
      )}
      <details>
        <summary>All recorded jobs ({jobs.length})</summary>
        {jobs.map((j) => (
          <p class="text-sm break-words" key={j.key}>
            {j.key} · {j.model} · {j.status} · {j.detail}
          </p>
        ))}
      </details>
    </>
  );
}

function FixBatchesSection({
  open,
  packets,
  copiedId,
  onCopy,
}: {
  open: (id: string) => void;
  packets: FixPacket[];
  copiedId: string | null;
  onCopy: (p: FixPacket) => void;
}) {
  return (
    <section class="space-y-3">
      <h2 class="section-label">Fix Batches ({packets.length})</h2>
      <div class="space-y-3">
        {packets.map((p) => (
          <div key={p.id} class="glass p-5 flex flex-wrap items-center justify-between gap-4">
            <div class="space-y-1">
              <div class="text-sm font-medium">
                {p.id} · {p.area} · worst {p.worst} · +{p.projectedLift} passing
              </div>
              <details>
                <summary>Evidence for {p.criteria.length} criteria</summary>
                {p.criteria.map((id) => (
                  <button class="audit-row" type="button" key={id} onClick={() => open(id)}>
                    {id}
                  </button>
                ))}
              </details>
              <div class="text-xs text-[var(--fg-muted)] font-mono">
                {p.files.slice(0, 4).join(", ")}
                {p.files.length > 4 ? ` +${p.files.length - 4} more` : ""}
              </div>
            </div>
            <button
              type="button"
              onClick={() => onCopy(p)}
              class="bg-stone-200/80 dark:bg-stone-800 px-4 py-1.5 text-xs font-medium hover:bg-stone-300/70 dark:hover:bg-stone-700 transition"
            >
              {copiedId === p.id ? "Copied" : "Copy Agent Fix Packet"}
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

function StaticSummarySection({ dossier }: { dossier: NonNullable<RunDetail["staticDossier"]> }) {
  return (
    <section class="space-y-2">
      <h2 class="section-label">Static Engine ({dossier.findings.length} findings)</h2>
      <div class="flex flex-wrap gap-2">
        {dossier.tools.map((t) => (
          <span
            key={t.tool}
            class="bg-stone-100 dark:bg-stone-900 px-3 py-1 text-xs text-stone-600 dark:text-stone-400"
          >
            {t.tool}:{" "}
            {t.status === "skipped" ? "skipped" : `${t.findingCount} (${(t.durationMs / 1000).toFixed(1)}s)`}
          </span>
        ))}
      </div>
    </section>
  );
}

function GraphifyButton() {
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/graphify/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { available?: boolean } | null) => {
        if (d?.available) setAvailable(true);
      })
      .catch(() => undefined);
  }, []);

  if (!available) return null;

  const openGraph = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/graphify", { method: "POST" });
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) throw new Error(data.error ?? "Failed to build code graph");
      window.open(data.url, "_blank", "noopener,noreferrer");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void openGraph()}
      title={error ?? "Build & open interactive Graphify code graph (HEAD snapshot)"}
      class="bg-stone-200/80 dark:bg-stone-800 hover:bg-stone-300/70 dark:hover:bg-stone-700 text-[var(--fg)] px-3.5 py-2 text-sm font-medium transition disabled:opacity-60"
    >
      {busy ? "Building graph…" : error ? "Graph failed" : "Code Graph"}
    </button>
  );
}

/** Run history as a score line: one dot per run of this repo, height = passing share, click to open. */
function ReaderHeader({
  runs,
  selectedRun,
  onSelectRun,
  comparison,
  unknownUsage,
}: Pick<ReaderViewProps, "runs" | "selectedRun" | "onSelectRun"> & {
  comparison?: RunComparison;
  unknownUsage: boolean;
}) {
  const usage = selectedRun?.usage?.total;
  return (
    <header class="space-y-2">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div class="space-y-2 animate-enter">
          <div class="section-label">{selectedRun.repo}</div>
          <h1
            style={{ viewTransitionName: "hero" }}
            class="text-3xl font-semibold tracking-[-0.035em] tabular-nums"
          >
            {selectedRun.passing}
            <span class="text-stone-400 dark:text-stone-600 font-normal"> / {selectedRun.counted}</span>
            <span class="ml-3 text-lg font-medium tracking-normal text-[var(--fg-muted)]">passing</span>
          </h1>
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[var(--fg-muted)] tabular-nums">
            {selectedRun.commitUrl ? (
              <a
                href={selectedRun.commitUrl}
                target="_blank"
                rel="noreferrer"
                class="font-mono text-[var(--fg)] underline decoration-stone-300 dark:decoration-stone-600 underline-offset-4 hover:decoration-current"
              >
                {selectedRun.sha.slice(0, 9)}
              </a>
            ) : (
              <span class="font-mono">{selectedRun.sha.slice(0, 9)}</span>
            )}
            <span>{shortDate(selectedRun.at)}</span>
            {comparison && (
              <span
                class={
                  comparison.passingDelta >= 0
                    ? "text-good-600 dark:text-good-300"
                    : "text-bad-600 dark:text-bad-300"
                }
              >
                {comparison.passingDelta >= 0 ? `+${comparison.passingDelta}` : comparison.passingDelta}{" "}
                across {comparison.comparable} comparable grades vs baseline ({comparison.improved.length} ↑ ·{" "}
                {comparison.regressed.length} ↓)
              </span>
            )}
            {usage && !unknownUsage && (
              <span
                title={`Uncached: ${usage.inputTokens.toLocaleString()} · Cached: ${usage.cachedInputTokens.toLocaleString()} · Cache write: ${usage.cacheWriteTokens.toLocaleString()} · Output: ${usage.outputTokens.toLocaleString()}`}
              >
                {formatTokens(usage.inputTokens + usage.cachedInputTokens + usage.cacheWriteTokens)} in ·{" "}
                {formatTokens(usage.outputTokens)} out · {formatCostUsd(usage.costUsd, usage.estimated)}
              </span>
            )}
          </div>
        </div>
        <div class="flex items-center gap-2 animate-enter" style={{ "--i": 1 }}>
          <GraphifyButton />
        </div>
      </div>
      <details>
        <summary>Run history</summary>
        <RunTimeline runs={runs} selectedRun={selectedRun} onSelectRun={onSelectRun} />
      </details>
    </header>
  );
}

function metadata(r: RunListEntry) {
  const scope = r.scoredScope;
  return (
    <p class="text-sm muted">
      {shortDate(r.at)} · {r.sha.slice(0, 9)} ·{" "}
      {scope ? `${scope.areas.join(", ")} / ${scope.angles.join(", ")}` : "Scope unavailable"} ·{" "}
      {r.models ? Object.values(r.models).filter(Boolean).join(", ") || "No models" : "Models unavailable"}
    </p>
  );
}

export function ReaderView({
  runs,
  selectedRun,
  selectedCellId,
  onSelectCell,
  onSelectRun,
}: ReaderViewProps) {
  const [base, setBase] = useState(
    () => runs[runs.findIndex((r) => r.runId === selectedRun.runId) + 1]?.runId ?? "",
  );

  const { detail, comparison, loading, loadError, compareError } = useRunDetail(selectedRun, base);
  const report = detail && coverage(detail);

  const criteria = detail?.scoreboard?.criteria ?? [];
  const activeCriterion = criteria.find((c) => c.id === selectedCellId);
  const [panel, selectPanel] = useState<Panel>("Explorer");
  const jumpToRun = (id: string) => {
    const target = runs.find((r) => r.runId === id);
    if (target) onSelectRun(target);
  };

  return (
    <div class="audit-page">
      <ReaderHeader
        runs={runs}
        selectedRun={selectedRun}
        comparison={comparison}
        unknownUsage={!report || report.unknownUsage}
        onSelectRun={onSelectRun}
      />
      {report && <Summary report={report} criteria={criteria} selectPanel={selectPanel} />}
      <Panels panel={panel} select={selectPanel} />
      {loadError && <p role="alert">Failed to load run details: {loadError}</p>}
      {loading && <p role="status">Loading audit…</p>}
      {selectedCellId && detail && !activeCriterion && (
        <p role="alert">Check {selectedCellId} unavailable for this run.</p>
      )}
      {panel === "Explorer" && detail && (
        <>
          <Explorer
            open={onSelectCell}
            tiles={criteria.map((c) => ({
              id: c.id,
              area: c.area,
              angle: c.angle,
              question: c.question,
              label: c.grade ?? "?",
              status: [
                c.stale ? "Stale" : c.trend === "carried" ? "Carried" : "Fresh",
                c.grade ?? "Ungraded",
                c.single ? "Single-source grade" : "",
                c.disputed ? "Disputed" : "",
                c.threshold && `B threshold ${c.threshold}`,
              ]
                .filter(Boolean)
                .join(" · "),
              disputed: c.disputed,
              carried: c.trend === "carried",
              preview: <ReaderCellPreview c={c} models={detail.scoreboard?.models} />,
            }))}
          />
          <details>
            <summary>Compare runs and browse evidence</summary>
            <Compare
              runs={runs}
              selectedRun={selectedRun}
              base={base}
              setBase={setBase}
              jumpToRun={jumpToRun}
              compareError={compareError}
            />
            <Checks criteria={criteria} comparison={comparison} onSelectCell={onSelectCell} />
          </details>
        </>
      )}
      {panel === "Improvements" && (
        <Improvements
          detail={detail}
          criteria={criteria}
          selectedRun={selectedRun}
          runs={runs}
          jumpToRun={jumpToRun}
          comparison={comparison}
          onSelectCell={onSelectCell}
        />
      )}
      {panel === "Execution" && detail && (
        <>
          {report && <Coverage report={report} total={criteria.length} />}
          <SavedCalls detail={detail} />
          {detail.staticDossier && <StaticSummarySection dossier={detail.staticDossier} />}
        </>
      )}

      {activeCriterion && (
        <CellModal
          criterion={activeCriterion}
          models={detail?.scoreboard?.models}
          currentRunId={selectedRun.runId}
          runs={runs}
          onJumpToRun={jumpToRun}
          staticFindings={(detail?.staticDossier?.findings ?? []).filter(
            (f) => f.angle === activeCriterion.angle,
          )}
          onClose={() => onSelectCell(null)}
        />
      )}
    </div>
  );
}
function gradeRank(grade: MergedCriterion["grade"]) {
  return !grade ? 1 : grade > "B" ? 2 : 3;
}
function checkRow(c: MergedCriterion, comparison?: RunComparison) {
  const regression = comparison?.regressed.find((d) => d.id === c.id);
  const delta = regression ?? comparison?.improved.find((d) => d.id === c.id);
  const change = regression
    ? "Regressed"
    : delta
      ? "Improved"
      : comparison
        ? "No reported change"
        : "No comparison";
  const values = [
    c.grade ?? "Missing",
    c.area,
    change,
    c.stale ? "Stale" : c.trend === "carried" ? "Carried" : "Fresh",
  ];
  return { c, values, delta, rank: regression ? 0 : gradeRank(c.grade) };
}
function Checks({
  criteria,
  comparison,
  onSelectCell,
}: {
  criteria: MergedCriterion[];
  comparison?: RunComparison;
  onSelectCell: ReaderViewProps["onSelectCell"];
}) {
  const [filters, setFilters] = useState<Record<string, string>>({});
  const rows = criteria.map((c) => checkRow(c, comparison));
  const shown = rows
    .filter((r) =>
      ["Grade", "Area", "Change", "Freshness"].every((k, i) => !filters[k] || filters[k] === r.values[i]),
    )
    .sort((a, b) => a.rank - b.rank);
  return (
    <section class="space-y-3">
      <h2 class="text-xl font-semibold">Checks and evidence</h2>
      <p class="text-sm muted">A and B pass. C to E need work. Missing means no grade.</p>
      <div class="flex flex-wrap gap-2">
        {["Grade", "Area", "Change", "Freshness"].map((label, i) => (
          <select
            key={label}
            aria-label={label}
            value={filters[label] ?? ""}
            onChange={(e) => setFilters({ ...filters, [label]: e.currentTarget.value })}
          >
            <option value="">{label} · All</option>
            {[...new Set(rows.map((r) => r.values[i]))].map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        ))}
      </div>
      <p role="status">{shown.length} matching checks</p>
      <div class="max-h-96 overflow-auto">
        {shown.map(({ c, values, delta }) => (
          <button type="button" key={c.id} class="audit-row" onClick={() => onSelectCell(c.id)}>
            <strong>
              {c.area} / {c.angle}
            </strong>
            <span>
              {delta ? `${delta.from} → ` : ""}
              {values[0]} · {values[2]} · {values[3]}
            </span>
            <span class="basis-full text-sm muted">
              {c.grade ? (c.failingClauses[0]?.ask ?? c.question) : missingReason(c)}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
function Coverage({ report, total }: { report: ReturnType<typeof coverage>; total: number }) {
  return (
    <section role="status" class="glass p-4 space-y-1">
      <h2 class="text-lg font-semibold">
        {report.incomplete ? "Incomplete audit" : "Assessment coverage"} · {report.missing ?? "Unknown"} of{" "}
        {total} ungraded
      </h2>
      {report.decisions && <p>{report.decisions}</p>}
      <p>Broad Read {report.broad}</p>
      {!!report.excluded.length && (
        <details>
          <summary>{report.excluded.length} excluded from scoring</summary>
          {report.excluded.map((c) => (
            <p key={c.id}>
              {c.id} · {c.reason}
            </p>
          ))}
        </details>
      )}
      {!!report.unresolved && <p>{report.unresolved} unresolved checks at settlement</p>}
      {report.checker.total > 0 && (
        <details>
          <summary>
            Checker claims without a ruling · {report.checker.unruled}/{report.checker.total}
          </summary>
          {report.checker.reasons.map((reason) => (
            <p key={reason}>{reason}</p>
          ))}
        </details>
      )}
      {report.failures.map((failure, i) => (
        <p key={failure + i} class="text-bad-700 dark:text-bad-300">
          {failure}
        </p>
      ))}
      {report.unknownUsage && <p>Usage unknown for some attempts. Recorded totals are incomplete.</p>}
    </section>
  );
}
function Compare({
  runs,
  selectedRun,
  base,
  setBase,
  jumpToRun,
  compareError,
}: Pick<ReaderViewProps, "runs" | "selectedRun"> & {
  base: string;
  setBase: (id: string) => void;
  jumpToRun: (id: string) => void;
  compareError?: string;
}) {
  const baseline = runs.find((r) => r.runId === base);
  const option = (r: RunListEntry) => (
    <option key={r.runId} value={r.runId}>
      {r.runId}
    </option>
  );
  return (
    <section class="space-y-2">
      <label>
        Result{" "}
        <select
          value={selectedRun.runId}
          onChange={(e) => {
            jumpToRun(e.currentTarget.value);
          }}
        >
          {runs.map(option)}
        </select>
      </label>
      {metadata(selectedRun)}
      {runs.length > 1 && (
        <>
          <label>
            Compare with{" "}
            <select value={base} onChange={(e) => setBase(e.currentTarget.value)}>
              <option value="">No comparison</option>
              {runs.filter((r) => r.runId !== selectedRun.runId).map(option)}
            </select>
          </label>
          {baseline && metadata(baseline)}
          {compareError && <p role="alert">Comparison unavailable. {compareError}</p>}
        </>
      )}
    </section>
  );
}
function Improvements({
  detail,
  criteria,
  selectedRun,
  runs,
  jumpToRun,
  comparison,
  onSelectCell,
}: Pick<ReaderViewProps, "selectedRun" | "runs" | "onSelectCell"> & {
  detail?: RunDetail | null;
  criteria: MergedCriterion[];
  jumpToRun: (id: string) => void;
  comparison?: RunComparison;
}) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const packets = detail?.scoreboard?.fixPackets ?? [];

  const copyPacket = async (packet: FixPacket) => {
    await navigator.clipboard.writeText(formatFixPacketMarkdown(packet));
    setCopiedId(packet.id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  return (
    <>
      {packets.length ? (
        <FixBatchesSection
          open={onSelectCell}
          packets={packets}
          copiedId={copiedId}
          onCopy={(p) => void copyPacket(p)}
        />
      ) : (
        <p>No fix batches recorded. Ungraded criteria can still need evidence.</p>
      )}
      {detail?.broadRead && (
        <BroadReadSection
          broadRead={detail.broadRead}
          broadMeta={detail.broadMeta}
          currentRunId={selectedRun.runId}
          runs={runs}
          onJumpToRun={jumpToRun}
          markers={detail.staticDossier?.markers ?? []}
        />
      )}

      <Checks criteria={criteria} comparison={comparison} onSelectCell={onSelectCell} />
    </>
  );
}
function Summary({
  report,
  criteria,
  selectPanel,
}: {
  report: ReturnType<typeof coverage>;
  criteria: MergedCriterion[];
  selectPanel: (p: Panel) => void;
}) {
  return (
    <div class="run-summary">
      <strong>
        {criteria.filter((c) => c.grade).length} / {criteria.length} graded
      </strong>
      <span>{report.decisions}</span>
      <span>Broad Read {report.broad}</span>
      {report.incomplete && (
        <button type="button" onClick={() => selectPanel("Execution")}>
          Incomplete · {report.failures.length} failed calls
        </button>
      )}
    </div>
  );
}
