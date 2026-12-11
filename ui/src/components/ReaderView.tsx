import { useEffect, useState } from "preact/hooks";
import type { FixPacket, MergedCriterion } from "../../../src/core/scoreboard-schema";
import { formatCostUsd, formatFixPacketMarkdown, formatTokens } from "../../../src/shared/policy";
import type { RunComparison, RunDetail, RunListEntry } from "../../../src/shared/types";
import { clauseDotClass, clauseLabel, gradeBadgeClass } from "../styles";
import { BroadReadSection } from "./BroadReadSection";
import { CellModal } from "./CellModal";
import { GradeTile, MatrixTableShell } from "./MatrixTableShell";

interface ReaderViewProps {
  runs: RunListEntry[];
  runsLoaded: boolean;
  selectedRun: RunListEntry | null;
  activeRun: { runId: string; repoSlug: string } | null;
  selectedCellId: string | null;
  onSelectCell: (criterionId: string | null) => void;
  onSelectRun: (run: RunListEntry) => void;
  onOpenLiveRun: () => void;
  onStartNewRun: () => void;
}

function MatrixCell({
  c,
  hasCarried,
  onSelect,
}: {
  c: MergedCriterion;
  hasCarried: boolean;
  onSelect: () => void;
}) {
  const isCarried = c.trend === "carried";
  return (
    <GradeTile
      cellId={c.id}
      label={c.grade ?? "?"}
      tone={gradeBadgeClass(c.grade)}
      dots={Object.entries(c.checks).map(([id, passed]) => ({
        id,
        title: `${id}: ${clauseLabel(passed)}`,
        class: clauseDotClass(passed),
      }))}
      title={isCarried ? `${c.question} (carried from previous run)` : c.question}
      settleKey={c.grade ?? "?"}
      ariaLabel={`${c.area} ${c.angle}: ${c.grade ?? "not assessed"}`}
      muted={isCarried}
      emphasized={hasCarried && !isCarried}
      defect={c.defects.some((d) => d.confirmed)}
      onSelect={onSelect}
    />
  );
}

function HealthMatrixTable({
  areas,
  angles,
  criteria,
  onSelectCell,
}: {
  areas: string[];
  angles: string[];
  criteria: MergedCriterion[];
  onSelectCell: (id: string) => void;
}) {
  const hasCarried = criteria.some((c) => c.trend === "carried");
  return (
    <section class="space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2 section-label">
        <span>Health Matrix — click any cell to inspect</span>
        {hasCarried && (
          <span class="font-normal">
            Muted cells carried from previous run · highlighted cells scored in this run
          </span>
        )}
      </div>
      <MatrixTableShell
        areas={areas}
        angles={angles}
        renderCell={(area, angle) => {
          const c = criteria.find((item) => item.area === area && item.angle === angle);
          return c ? <MatrixCell c={c} hasCarried={hasCarried} onSelect={() => onSelectCell(c.id)} /> : null;
        }}
      />
    </section>
  );
}

function FixBatchesSection({
  packets,
  copiedId,
  onCopy,
}: {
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

function useRunDetail(selectedRun: RunListEntry | null, runs: RunListEntry[]) {
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [comparison, setComparison] = useState<RunComparison | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const repo = selectedRun?.repo ?? null;
  const runId = selectedRun?.runId ?? null;
  const prevRunId = (() => {
    if (!repo || !runId) return null;
    const idx = runs.findIndex((r) => r.runId === runId && r.repo === repo);
    const prev = idx >= 0 ? runs[idx + 1] : undefined;
    return prev && prev.repo === repo ? prev.runId : null;
  })();

  useEffect(() => {
    if (!repo || !runId) {
      setDetail(null);
      setComparison(null);
      setLoadError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setDetail(null);
    setComparison(null);
    fetch(`/api/runs/${encodeURIComponent(repo)}/${encodeURIComponent(runId)}`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<RunDetail>;
      })
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : "Failed to load run");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    if (prevRunId) {
      fetch(
        `/api/runs/${encodeURIComponent(repo)}/${encodeURIComponent(prevRunId)}/compare/${encodeURIComponent(runId)}`,
      )
        .then((r) => (r.ok ? (r.json() as Promise<RunComparison>) : null))
        .then((c) => {
          if (!cancelled) setComparison(c);
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [repo, runId, prevRunId]);

  return { detail, comparison, loading, loadError };
}

const shortDate = (iso: string) => iso.slice(0, 16).replace("T", " ");

/** Run history as a score line: one dot per run of this repo, height = passing share, click to open. */
function RunTimeline({
  runs,
  selectedRun,
  onSelectRun,
}: {
  runs: RunListEntry[];
  selectedRun: RunListEntry;
  onSelectRun: (run: RunListEntry) => void;
}) {
  const [hovered, setHovered] = useState<RunListEntry | null>(null);
  const series = runs.filter((r) => r.repo === selectedRun.repo).reverse();
  if (series.length < 2) return null;
  const x = (i: number) => (i / (series.length - 1)) * 100;
  const y = (r: RunListEntry) => 100 - (r.counted ? (r.passing / r.counted) * 100 : 0);
  const shown = hovered ?? selectedRun;
  return (
    <div class="space-y-2 animate-enter" style={{ "--i": 2 }}>
      <div class="relative h-16 mx-2">
        <svg
          class="absolute inset-0 w-full h-full overflow-visible"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <polyline
            points={series.map((r, i) => `${x(i)},${y(r)}`).join(" ")}
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            vector-effect="non-scaling-stroke"
            class="text-live-400/60"
          />
        </svg>
        {series.map((r, i) => {
          const active = r.runId === selectedRun.runId;
          return (
            <button
              key={r.runId}
              type="button"
              aria-label={`${shortDate(r.at)} · ${r.sha.slice(0, 7)} · ${r.passing}/${r.counted}`}
              aria-current={active}
              onClick={() => onSelectRun(r)}
              onMouseEnter={() => setHovered(r)}
              onMouseLeave={() => setHovered(null)}
              onFocus={() => setHovered(r)}
              onBlur={() => setHovered(null)}
              class="absolute -translate-x-1/2 -translate-y-1/2 p-2 group"
              style={{ left: `${x(i)}%`, top: `${y(r)}%` }}
            >
              <span
                class={`block transition duration-200 group-hover:scale-150 ${
                  active
                    ? "w-3.5 h-3.5 bg-live-500 ring-4 ring-live-500/25"
                    : "w-2 h-2 bg-live-300 dark:bg-live-400/70"
                }`}
              />
            </button>
          );
        })}
      </div>
      <div class="flex justify-between gap-3 text-xs text-[var(--fg-muted)] tabular-nums">
        <span>{shortDate(series[0]?.at ?? "")}</span>
        <span class="text-[var(--fg)]">
          <span class="font-mono">{shown.sha.slice(0, 7)}</span> · {shortDate(shown.at)} · {shown.passing}/
          {shown.counted}
        </span>
        <span>{shortDate(series[series.length - 1]?.at ?? "")}</span>
      </div>
    </div>
  );
}

function ReaderHeader({
  runs,
  runsLoaded,
  selectedRun,
  activeRun,
  comparison,
  onSelectRun,
  onOpenLiveRun,
  onStartNewRun,
}: {
  runs: RunListEntry[];
  runsLoaded: boolean;
  selectedRun: RunListEntry | null;
  activeRun: { runId: string; repoSlug: string } | null;
  comparison: RunComparison | null;
  onSelectRun: (run: RunListEntry) => void;
  onOpenLiveRun: () => void;
  onStartNewRun: () => void;
}) {
  const usage = selectedRun?.usage?.total;
  return (
    <header class="space-y-6">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div class="space-y-2 animate-enter">
          <div class="section-label">{selectedRun ? selectedRun.repo : "Codebase Health"}</div>
          <h1
            style={{ viewTransitionName: "hero" }}
            class="text-4xl sm:text-5xl font-semibold tracking-[-0.035em] tabular-nums"
          >
            {selectedRun ? (
              <>
                {selectedRun.passing}
                <span class="text-stone-400 dark:text-stone-600 font-normal"> / {selectedRun.counted}</span>
                <span class="ml-3 text-lg font-medium tracking-normal text-[var(--fg-muted)]">passing</span>
              </>
            ) : runsLoaded ? (
              "No runs yet"
            ) : (
              "Loading runs…"
            )}
          </h1>
          {selectedRun && (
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
                  {comparison.passingDelta >= 0 ? `+${comparison.passingDelta}` : comparison.passingDelta} vs
                  previous run ({comparison.improved.length} ↑ · {comparison.regressed.length} ↓)
                </span>
              )}
              {usage && (
                <span
                  title={`Uncached: ${usage.inputTokens.toLocaleString()} · Cached: ${usage.cachedInputTokens.toLocaleString()} · Cache write: ${usage.cacheWriteTokens.toLocaleString()} · Output: ${usage.outputTokens.toLocaleString()}`}
                >
                  {formatTokens(usage.inputTokens + usage.cachedInputTokens)} in ·{" "}
                  {formatTokens(usage.outputTokens)} out · {formatCostUsd(usage.costUsd, usage.estimated)}
                </span>
              )}
            </div>
          )}
        </div>
        <div class="flex items-center gap-2 animate-enter" style={{ "--i": 1 }}>
          {activeRun && (
            <button
              type="button"
              onClick={onOpenLiveRun}
              class="bg-live-500/12 text-live-700 dark:text-live-300 px-4 py-2 text-sm font-medium flex items-center gap-2 hover:bg-live-500/20 transition"
            >
              <span class="w-1.5 h-1.5 bg-live-500 animate-pulse" />
              Live · {activeRun.runId.slice(0, 16)}
            </button>
          )}
          <button
            type="button"
            onClick={onStartNewRun}
            class="bg-live-600 hover:bg-live-700 text-[var(--surface)] px-4 py-2 text-sm font-medium active:scale-[0.98] transition"
          >
            New Audit
          </button>
        </div>
      </div>
      {selectedRun && <RunTimeline runs={runs} selectedRun={selectedRun} onSelectRun={onSelectRun} />}
    </header>
  );
}

export function ReaderView({
  runs,
  runsLoaded,
  selectedRun,
  activeRun,
  selectedCellId,
  onSelectCell,
  onSelectRun,
  onOpenLiveRun,
  onStartNewRun,
}: ReaderViewProps) {
  const { detail, comparison, loading, loadError } = useRunDetail(selectedRun, runs);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const criteria = detail?.scoreboard?.criteria ?? [];
  const activeCriterion: MergedCriterion | null = selectedCellId
    ? (criteria.find((c) => c.id === selectedCellId) ?? null)
    : null;
  const areas = [...new Set(criteria.map((c) => c.area))];
  const angles = [...new Set(criteria.map((c) => c.angle))];
  const packets = detail?.scoreboard?.fixPackets ?? [];

  const copyPacket = async (packet: FixPacket) => {
    await navigator.clipboard.writeText(formatFixPacketMarkdown(packet));
    setCopiedId(packet.id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  return (
    <div class="max-w-5xl mx-auto py-12 px-6 space-y-12">
      <ReaderHeader
        runs={runs}
        runsLoaded={runsLoaded}
        selectedRun={selectedRun}
        activeRun={activeRun}
        comparison={comparison}
        onSelectRun={onSelectRun}
        onOpenLiveRun={onOpenLiveRun}
        onStartNewRun={onStartNewRun}
      />

      {loadError && (
        <div class="bg-bad-500/10 text-bad-700 dark:text-bad-300 px-4 py-3 text-xs">
          Failed to load run details: {loadError}
        </div>
      )}

      {loading && (
        <div class="py-16 text-center text-sm text-[var(--fg-muted)] animate-pulse">Loading run details…</div>
      )}

      {!loading && areas.length > 0 && (
        <HealthMatrixTable areas={areas} angles={angles} criteria={criteria} onSelectCell={onSelectCell} />
      )}

      {!loading && detail?.broadRead && (
        <BroadReadSection
          broadRead={detail.broadRead}
          broadMeta={detail.broadMeta}
          markers={detail.staticDossier?.markers ?? []}
        />
      )}

      {!loading && packets.length > 0 && (
        <FixBatchesSection packets={packets} copiedId={copiedId} onCopy={(p) => void copyPacket(p)} />
      )}

      {!loading && detail?.staticDossier && <StaticSummarySection dossier={detail.staticDossier} />}

      {activeCriterion && (
        <CellModal
          criterion={activeCriterion}
          staticFindings={(detail?.staticDossier?.findings ?? []).filter(
            (f) => f.angle === activeCriterion.angle,
          )}
          onClose={() => onSelectCell(null)}
        />
      )}
    </div>
  );
}
