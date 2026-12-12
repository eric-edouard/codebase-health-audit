import { useEffect, useState } from "preact/hooks";
import type { FixPacket, MergedCriterion, StoredScoreboard } from "../../../src/core/scoreboard-schema";
import { scorerLabel } from "../../../src/shared/live-progress";
import { formatCostUsd, formatFixPacketMarkdown, formatTokens, shortDate } from "../../../src/shared/policy";
import type { RunComparison, RunDetail, RunListEntry } from "../../../src/shared/types";
import { clauseDotClass, clauseLabel, clauseTextClass, gradeBadgeClass } from "../styles";
import { BroadReadSection } from "./BroadReadSection";
import { CellModal } from "./CellModal";
import { GradeTile, MatrixSkeleton, MatrixTableShell } from "./MatrixTableShell";
import { RunTimeline } from "./RunTimeline";
import { useRunDetail } from "./runDetailCache";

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
      {checkEntries.length > 0 ? (
        <div class="space-y-1">
          {checkEntries.map(([id, passed]) => (
            <div
              key={id}
              class="flex items-center justify-between gap-2 bg-stone-100/80 dark:bg-stone-800/60 px-2.5 py-1 text-[11px] font-mono"
            >
              <span class="truncate">{id}</span>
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

function MatrixCell({
  c,
  models,
  hasCarried,
  onSelect,
}: {
  c: MergedCriterion;
  models?: StoredScoreboard["models"];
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
      preview={<ReaderCellPreview c={c} models={models} />}
      onSelect={onSelect}
    />
  );
}

function HealthMatrixTable({
  areas,
  angles,
  criteria,
  models,
  onSelectCell,
}: {
  areas: string[];
  angles: string[];
  criteria: MergedCriterion[];
  models?: StoredScoreboard["models"];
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
          return c ? (
            <MatrixCell c={c} models={models} hasCarried={hasCarried} onSelect={() => onSelectCell(c.id)} />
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
  runsLoaded,
  selectedRun,
  activeRun,
  comparison,
  onSelectRun,
  onPreviewRun,
  onOpenLiveRun,
  onStartNewRun,
}: {
  runs: RunListEntry[];
  runsLoaded: boolean;
  selectedRun: RunListEntry | null;
  activeRun: { runId: string; repoSlug: string } | null;
  comparison: RunComparison | null;
  onSelectRun: (run: RunListEntry) => void;
  onPreviewRun: (run: RunListEntry | null) => void;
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
                  {formatTokens(usage.inputTokens + usage.cachedInputTokens + usage.cacheWriteTokens)} in ·{" "}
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
          <GraphifyButton />
          <button
            type="button"
            onClick={onStartNewRun}
            class="bg-live-600 hover:bg-live-700 text-[var(--surface)] px-4 py-2 text-sm font-medium active:scale-[0.98] transition"
          >
            New Audit
          </button>
        </div>
      </div>
      {selectedRun && (
        <RunTimeline
          runs={runs}
          selectedRun={selectedRun}
          onSelectRun={onSelectRun}
          onPreviewRun={onPreviewRun}
        />
      )}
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
  const [previewRun, setPreviewRun] = useState<RunListEntry | null>(null);
  const shownRun = previewRun ?? selectedRun;
  const { detail, comparison, loading, loadError } = useRunDetail(shownRun, runs);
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

  const jumpToRun = (runId: string) => {
    const target = runs.find((r) => r.runId === runId);
    if (target) {
      onSelectCell(null);
      onSelectRun(target);
    }
  };

  return (
    <div class="max-w-6xl mx-auto pt-4 pb-12 px-6 lg:px-10 space-y-10">
      <ReaderHeader
        runs={runs}
        runsLoaded={runsLoaded}
        selectedRun={shownRun}
        activeRun={activeRun}
        comparison={comparison}
        onSelectRun={onSelectRun}
        onPreviewRun={setPreviewRun}
        onOpenLiveRun={onOpenLiveRun}
        onStartNewRun={onStartNewRun}
      />

      {loadError && (
        <div class="bg-bad-500/10 text-bad-700 dark:text-bad-300 px-4 py-3 text-xs">
          Failed to load run details: {loadError}
        </div>
      )}

      {(loading || !runsLoaded) && !detail && <MatrixSkeleton label="Loading audit matrix…" />}

      {areas.length > 0 && (
        <HealthMatrixTable
          areas={areas}
          angles={angles}
          criteria={criteria}
          models={detail?.scoreboard?.models}
          onSelectCell={onSelectCell}
        />
      )}

      {detail?.broadRead && (
        <BroadReadSection
          broadRead={detail.broadRead}
          broadMeta={detail.broadMeta}
          currentRunId={shownRun?.runId}
          runs={runs}
          onJumpToRun={jumpToRun}
          markers={detail.staticDossier?.markers ?? []}
        />
      )}

      {packets.length > 0 && (
        <FixBatchesSection packets={packets} copiedId={copiedId} onCopy={(p) => void copyPacket(p)} />
      )}

      {detail?.staticDossier && <StaticSummarySection dossier={detail.staticDossier} />}

      {activeCriterion && (
        <CellModal
          criterion={activeCriterion}
          models={detail?.scoreboard?.models}
          currentRunId={shownRun?.runId}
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
