import { useEffect, useState } from "preact/hooks";
import type { FixPacket, MergedCriterion, RunComparison, RunDetail, RunListEntry } from "../types";
import { BroadReadSection } from "./BroadReadSection";
import { CellModal } from "./CellModal";

interface ReaderViewProps {
  runs: RunListEntry[];
  selectedRun: RunListEntry | null;
  activeRun: { runId: string; repoSlug: string } | null;
  selectedCellId: string | null;
  onSelectCell: (criterionId: string | null) => void;
  onSelectRun: (run: RunListEntry) => void;
  onOpenLiveRun: () => void;
  onStartNewRun: () => void;
}

const GRADE_STYLE: Record<string, string> = {
  A: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  B: "bg-teal-500/15 text-teal-700 dark:text-teal-300",
  C: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  D: "bg-orange-500/15 text-orange-700 dark:text-orange-300",
  E: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
};

function formatPacketPrompt(p: FixPacket): string {
  const lines = [
    `# Fix Packet ${p.id} (${p.area} · worst ${p.worst} · +${p.projectedLift} passing)`,
    "",
    "## Failing clauses",
    ...p.failingClauses.map((f) => `- [${f.tier}] ${f.criterion}.${f.clause}: ${f.ask}`),
    "",
    "## Violating sites",
    ...p.quotes.map((q) => `- ${q.file}${q.line ? `:${q.line}` : ""} (${q.criterion}.${q.clause}): ${q.text}`),
  ];
  if (p.callers.length > 0) {
    lines.push("", "## Callers", ...p.callers.map((c) => `- ${c}`));
  }
  return lines.join("\n");
}

export function ReaderView({
  runs,
  selectedRun,
  activeRun,
  selectedCellId,
  onSelectCell,
  onSelectRun,
  onOpenLiveRun,
  onStartNewRun,
}: ReaderViewProps) {
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [comparison, setComparison] = useState<RunComparison | null>(null);
  const [loading, setLoading] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedRun) return;
    setLoading(true);
    setComparison(null);
    fetch(`/api/runs/${encodeURIComponent(selectedRun.repo)}/${encodeURIComponent(selectedRun.runId)}`)
      .then((r) => r.json())
      .then((d: RunDetail) => setDetail(d))
      .finally(() => setLoading(false));

    const idx = runs.findIndex((r) => r.runId === selectedRun.runId && r.repo === selectedRun.repo);
    const previous = idx >= 0 ? runs[idx + 1] : undefined;
    if (previous && previous.repo === selectedRun.repo) {
      fetch(
        `/api/runs/${encodeURIComponent(selectedRun.repo)}/${encodeURIComponent(previous.runId)}/compare/${encodeURIComponent(selectedRun.runId)}`,
      )
        .then((r) => (r.ok ? r.json() : null))
        .then((c: RunComparison | null) => setComparison(c));
    }
  }, [selectedRun, runs]);

  const criteria = detail?.scoreboard?.criteria ?? [];
  const activeCriterion: MergedCriterion | null = selectedCellId
    ? (criteria.find((c) => c.id === selectedCellId) ?? null)
    : null;
  const areas = [...new Set(criteria.map((c) => c.area))];
  const angles = [...new Set(criteria.map((c) => c.angle))];
  const packets = detail?.scoreboard?.fixPackets ?? [];

  const copyPacket = async (packet: FixPacket) => {
    await navigator.clipboard.writeText(formatPacketPrompt(packet));
    setCopiedId(packet.id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  return (
    <div class="max-w-5xl mx-auto py-12 px-6 space-y-12">
      <header class="flex flex-wrap items-end justify-between gap-4">
        <div class="space-y-1">
          <div class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Codebase Health</div>
          <h1 class="text-2xl font-medium tracking-tight">
            {selectedRun ? `${selectedRun.repo} · ${selectedRun.passing}/${selectedRun.counted} passing` : "No runs yet"}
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
              {comparison && (
                <>
                  <span>·</span>
                  <span class={comparison.passingDelta >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}>
                    {comparison.passingDelta >= 0 ? `+${comparison.passingDelta}` : comparison.passingDelta} vs previous run
                    ({comparison.improved.length} ↑ · {comparison.regressed.length} ↓)
                  </span>
                </>
              )}
            </div>
          )}
        </div>

        <div class="flex items-center gap-3">
          {(runs.length > 1 || activeRun) && selectedRun && (
            <select
              aria-label="Select audit run"
              class="rounded-full bg-stone-200/70 dark:bg-stone-800 px-3.5 py-2 text-xs outline-none"
              value={selectedRun.runId}
              onChange={(e) => {
                const val = (e.target as HTMLSelectElement).value;
                if (activeRun && val === "__live__") {
                  onOpenLiveRun();
                  return;
                }
                const next = runs.find((r) => r.runId === val);
                if (next) onSelectRun(next);
              }}
            >
              {activeRun && (
                <option value="__live__">● Live · {activeRun.runId.slice(0, 16)} (running)</option>
              )}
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

      {loading && (
        <div class="py-16 text-center text-sm text-[var(--fg-muted)] animate-pulse">Loading run details…</div>
      )}

      {!loading && areas.length > 0 && (() => {
        const hasCarried = criteria.some((c) => c.trend === "carried");
        return (
        <section class="space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2 text-xs uppercase tracking-wider text-[var(--fg-muted)]">
            <span>Health Matrix — click any cell to inspect</span>
            {hasCarried && <span class="normal-case font-normal">Muted cells carried from previous run · highlighted cells scored in this run</span>}
          </div>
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
                    <td class="py-3 pr-4 text-sm font-medium">{area}</td>
                    {angles.map((angle) => {
                      const c = criteria.find((item) => item.area === area && item.angle === angle);
                      if (!c) return <td key={angle} class="py-2 px-2 text-center text-[var(--fg-muted)] dark:text-[var(--fg-muted)]">·</td>;
                      const isCarried = c.trend === "carried";
                      const style = c.grade
                        ? (GRADE_STYLE[c.grade] ?? "bg-stone-200 text-stone-700")
                        : "bg-stone-200/60 text-[var(--fg-muted)] dark:bg-stone-800 dark:text-stone-400";
                      const clauseEntries = Object.entries(c.checks);
                      return (
                        <td key={angle} class="py-2 px-2 text-center">
                          <button
                            type="button"
                            onClick={() => onSelectCell(c.id)}
                            class={`inline-flex flex-col items-center gap-1 group transition ${isCarried ? "opacity-40 hover:opacity-80" : ""}`}
                            title={isCarried ? `${c.question} (carried from previous run)` : c.question}
                          >
                            <span
                              class={`w-9 h-9 rounded-xl text-sm font-semibold inline-flex items-center justify-center transition group-hover:scale-105 ${style} ${hasCarried && !isCarried ? "ring-1 ring-stone-500/40 dark:ring-stone-400/40" : ""}`}
                            >
                              {c.grade ?? "—"}
                            </span>
                            {clauseEntries.length > 0 && (
                              <span class="flex items-center gap-0.5">
                                {clauseEntries.map(([clId, passed]) => (
                                  <span
                                    key={clId}
                                    title={`${clId}: ${passed === true ? "pass" : passed === false ? "fail" : "unscored"}`}
                                    class={`w-2 h-2 rounded-[2px] ${
                                      passed === true
                                        ? "bg-emerald-500"
                                        : passed === false
                                          ? "bg-rose-500"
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
        );
      })()}

      {!loading && detail?.broadRead && (
        <BroadReadSection
          broadRead={detail.broadRead}
          broadMeta={detail.broadMeta}
          markers={detail.staticDossier?.markers ?? []}
        />
      )}

      {!loading && !detail?.broadRead && detail?.broadMarkdown && (
        <section class="rounded-2xl bg-stone-100/80 dark:bg-stone-900/80 p-6 space-y-2">
          <h2 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Global Notes (Legacy Markdown)</h2>
          <pre class="whitespace-pre-wrap font-sans text-sm leading-relaxed text-stone-700 dark:text-stone-300">
            {detail.broadMarkdown}
          </pre>
        </section>
      )}

      {!loading && packets.length > 0 && (
        <section class="space-y-3">
          <h2 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Fix Batches ({packets.length})</h2>
          <div class="space-y-3">
            {packets.map((p) => (
              <div key={p.id} class="rounded-2xl bg-stone-100/80 dark:bg-stone-900/80 p-5 flex flex-wrap items-center justify-between gap-4">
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
                  onClick={() => void copyPacket(p)}
                  class="rounded-full bg-stone-200/80 dark:bg-stone-800 px-4 py-1.5 text-xs font-medium hover:bg-stone-300/70 dark:hover:bg-stone-700 transition"
                >
                  {copiedId === p.id ? "Copied" : "Copy Agent Fix Packet"}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {!loading && detail?.staticDossier && (
        <section class="space-y-2">
          <h2 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">
            Static Engine ({detail.staticDossier.findings.length} findings)
          </h2>
          <div class="flex flex-wrap gap-2">
            {detail.staticDossier.tools.map((t) => (
              <span key={t.tool} class="rounded-full bg-stone-100 dark:bg-stone-900 px-3 py-1 text-xs text-stone-600 dark:text-stone-400">
                {t.tool}: {t.status === "skipped" ? "skipped" : `${t.findingCount} (${(t.durationMs / 1000).toFixed(1)}s)`}
              </span>
            ))}
          </div>
        </section>
      )}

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
