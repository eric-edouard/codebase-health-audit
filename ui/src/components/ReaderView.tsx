import { useEffect, useState } from "preact/hooks";
import type { FixPacket, MergedCriterion } from "../../../src/core/scoreboard-schema";
import { formatCostUsd, formatFixPacketMarkdown, formatTokens } from "../../../src/shared/policy";
import type { RunComparison, RunDetail, RunListEntry } from "../../../src/shared/types";
import { clauseDotClass, clauseLabel, gradeBadgeClass } from "../styles";
import { BroadReadSection } from "./BroadReadSection";
import { CellModal } from "./CellModal";
import { MatrixTableShell } from "./MatrixTableShell";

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

function MatrixCellButton({
  c,
  hasCarried,
  onSelect,
}: {
  c: MergedCriterion;
  hasCarried: boolean;
  onSelect: () => void;
}) {
  const isCarried = c.trend === "carried";
  const clauseEntries = Object.entries(c.checks);
  return (
    <button
      type="button"
      onClick={onSelect}
      class={`inline-flex flex-col items-center gap-1 group transition ${isCarried ? "opacity-40 hover:opacity-80" : ""}`}
      title={isCarried ? `${c.question} (carried from previous run)` : c.question}
    >
      <span
        class={`w-9 h-9 rounded-xl text-sm font-semibold inline-flex items-center justify-center transition group-hover:scale-105 ${gradeBadgeClass(c.grade)} ${hasCarried && !isCarried ? "ring-1 ring-stone-500/40 dark:ring-stone-400/40" : ""}`}
      >
        {c.grade ?? "—"}
      </span>
      {clauseEntries.length > 0 && (
        <span class="flex items-center gap-0.5">
          {clauseEntries.map(([clId, passed]) => (
            <span
              key={clId}
              title={`${clId}: ${clauseLabel(passed)}`}
              class={`w-2 h-2 rounded-[2px] ${clauseDotClass(passed)}`}
            />
          ))}
        </span>
      )}
    </button>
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
      <div class="flex flex-wrap items-center justify-between gap-2 text-xs uppercase tracking-wider text-[var(--fg-muted)]">
        <span>Health Matrix — click any cell to inspect</span>
        {hasCarried && (
          <span class="normal-case font-normal">
            Muted cells carried from previous run · highlighted cells scored in this run
          </span>
        )}
      </div>
      <MatrixTableShell
        areas={areas}
        angles={angles}
        renderCell={(area, angle) => {
          const c = criteria.find((item) => item.area === area && item.angle === angle);
          return c ? (
            <MatrixCellButton c={c} hasCarried={hasCarried} onSelect={() => onSelectCell(c.id)} />
          ) : null;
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
      <h2 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Fix Batches ({packets.length})</h2>
      <div class="space-y-3">
        {packets.map((p) => (
          <div
            key={p.id}
            class="rounded-2xl bg-[var(--surface-muted)] p-5 flex flex-wrap items-center justify-between gap-4"
          >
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
              class="rounded-full bg-stone-200/80 dark:bg-stone-800 px-4 py-1.5 text-xs font-medium hover:bg-stone-300/70 dark:hover:bg-stone-700 transition"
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
      <h2 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">
        Static Engine ({dossier.findings.length} findings)
      </h2>
      <div class="flex flex-wrap gap-2">
        {dossier.tools.map((t) => (
          <span
            key={t.tool}
            class="rounded-full bg-stone-100 dark:bg-stone-900 px-3 py-1 text-xs text-stone-600 dark:text-stone-400"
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
    if (!repo || !runId) return;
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
  return (
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div class="space-y-1">
        <div class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Codebase Health</div>
        <h1 class="text-2xl font-medium tracking-tight">
          {selectedRun
            ? `${selectedRun.repo} · ${selectedRun.passing}/${selectedRun.counted} passing`
            : runsLoaded
              ? "No runs yet"
              : "Loading runs…"}
        </h1>
        {selectedRun && (
          <div class="flex flex-wrap items-center gap-3 text-xs text-[var(--fg-muted)]">
            {selectedRun.commitUrl ? (
              <a
                href={selectedRun.commitUrl}
                target="_blank"
                rel="noreferrer"
                class="font-mono underline decoration-stone-400/50 hover:text-stone-900 dark:hover:text-stone-100"
              >
                {selectedRun.sha.slice(0, 9)}
              </a>
            ) : (
              <span class="font-mono">{selectedRun.sha.slice(0, 9)}</span>
            )}
            <span>·</span>
            <span>{selectedRun.at.slice(0, 16).replace("T", " ")}</span>
            {selectedRun.usage && (
              <>
                <span>·</span>
                <span
                  class="font-mono"
                  title={`Uncached: ${selectedRun.usage.total.inputTokens.toLocaleString()} · Cached: ${selectedRun.usage.total.cachedInputTokens.toLocaleString()} · Cache write: ${selectedRun.usage.total.cacheWriteTokens.toLocaleString()} · Output: ${selectedRun.usage.total.outputTokens.toLocaleString()}`}
                >
                  {formatTokens(
                    selectedRun.usage.total.inputTokens + selectedRun.usage.total.cachedInputTokens,
                  )}{" "}
                  in ({formatTokens(selectedRun.usage.total.cachedInputTokens)} cached) ·{" "}
                  {formatTokens(selectedRun.usage.total.outputTokens)} out ·{" "}
                  {formatCostUsd(selectedRun.usage.total.costUsd, selectedRun.usage.total.estimated)}
                </span>
              </>
            )}
            {comparison && (
              <>
                <span>·</span>
                <span
                  class={
                    comparison.passingDelta >= 0
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-rose-600 dark:text-rose-400"
                  }
                >
                  {comparison.passingDelta >= 0 ? `+${comparison.passingDelta}` : comparison.passingDelta} vs
                  previous run ({comparison.improved.length} ↑ · {comparison.regressed.length} ↓)
                </span>
              </>
            )}
          </div>
        )}
      </div>
      <div class="flex items-center gap-3">
        {activeRun && (
          <button
            type="button"
            onClick={onOpenLiveRun}
            class="rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 px-3.5 py-2 text-xs font-medium hover:bg-indigo-500/25 transition"
          >
            ● Live · {activeRun.runId.slice(0, 16)}
          </button>
        )}
        {runs.length > 1 && selectedRun && (
          <select
            aria-label="Select audit run"
            class="rounded-full bg-stone-200/70 dark:bg-stone-800 px-3.5 py-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-stone-400"
            value={selectedRun.runId}
            onChange={(e) => {
              const next = runs.find((r) => r.runId === (e.target as HTMLSelectElement).value);
              if (next) onSelectRun(next);
            }}
          >
            {runs.map((r) => (
              <option key={r.runId} value={r.runId}>
                {r.runId.slice(0, 16)} · {r.sha.slice(0, 7)} ({r.passing}/{r.counted})
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          onClick={onStartNewRun}
          class="rounded-full bg-stone-900 text-stone-50 dark:bg-stone-100 dark:text-stone-900 px-4 py-2 text-xs font-medium hover:opacity-90 transition"
        >
          New Audit
        </button>
      </div>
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
        <div class="rounded-xl bg-rose-500/10 text-rose-700 dark:text-rose-300 px-4 py-3 text-xs">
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
