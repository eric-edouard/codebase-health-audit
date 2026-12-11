import { useState } from "preact/hooks";
import type { BroadRead, PonytailMarker } from "../types";

const TAG_STYLE: Record<string, string> = {
  delete: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
  yagni: "bg-orange-500/15 text-orange-700 dark:text-orange-300",
  shrink: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  native: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  stdlib: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  library: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
};

interface BroadReadSectionProps {
  broadRead: BroadRead;
  broadMeta?: {
    carriedFromRunId?: string;
    carriedFromSha?: string;
    freshCount: number;
    totalCount: number;
  } | null;
  markers?: PonytailMarker[];
}

function formatCutPrompt(cut: BroadRead["cleanCuts"][number]): string {
  return [
    `# Simplification Cut [${cut.tag}] (-${cut.estimatedLines} lines)`,
    `- **Cut:** ${cut.what}`,
    `- **Replacement:** ${cut.replacement}`,
    ...(cut.paths.length > 0 ? [`- **Paths:** ${cut.paths.join(", ")}`] : []),
  ].join("\n");
}

function formatDepDelta(deps: number): string {
  if (deps === 0) return "";
  return deps < 0 ? ` · ${deps} dep(s)` : ` · +${deps} dep(s)`;
}

export function BroadReadSection({ broadRead, broadMeta, markers = [] }: BroadReadSectionProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const net = broadRead.netSavings;
  const isCarried = Boolean(broadMeta?.carriedFromRunId);

  const copyCut = async (key: string, cut: BroadRead["cleanCuts"][number]) => {
    await navigator.clipboard.writeText(formatCutPrompt(cut));
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  return (
    <section class={`space-y-6 ${isCarried ? "opacity-75" : ""}`}>
      <div class="rounded-2xl bg-stone-100/80 dark:bg-stone-900/80 p-6 space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Global Read</div>
          {broadMeta && (
            <span class="rounded-full bg-amber-500/15 text-amber-800 dark:text-amber-200 px-2.5 py-0.5 text-[11px] font-mono">
              {broadMeta.carriedFromRunId
                ? `Carried from ${(broadMeta.carriedFromSha ?? broadMeta.carriedFromRunId).slice(0, 8)} · ${broadMeta.freshCount} cell(s) updated since`
                : `Scoped to ${broadMeta.freshCount}/${broadMeta.totalCount} cells`}
            </span>
          )}
        </div>
        <p class="text-lg font-medium tracking-tight">{broadRead.headline}</p>
        {net && (net.cleanLines > 0 || net.withDecisionsLines > 0) && (
          <div class="pt-1 flex flex-wrap gap-2 text-xs font-mono">
            <span class="rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 px-3 py-1">
              clean cuts: -{net.cleanLines} lines{formatDepDelta(net.cleanDeps)}
            </span>
            {net.withDecisionsLines > net.cleanLines && (
              <span class="rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 px-3 py-1">
                with owner decisions: -{net.withDecisionsLines} lines{formatDepDelta(net.withDecisionsDeps)}
              </span>
            )}
          </div>
        )}
      </div>

      {broadRead.systemicRisks.length > 0 && (
        <div class="space-y-2.5">
          <h2 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Systemic Risks</h2>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            {broadRead.systemicRisks.map((r) => (
              <div key={r.title} class="rounded-2xl bg-stone-100/80 dark:bg-stone-900/80 p-5 space-y-2">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-sm font-medium">{r.title}</span>
                  <span
                    class={`text-[11px] uppercase px-2 py-0.5 rounded-full ${
                      r.severity === "high"
                        ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                        : r.severity === "medium"
                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                          : "bg-stone-200 dark:bg-stone-800 text-[var(--fg-muted)]"
                    }`}
                  >
                    {r.severity}
                  </span>
                </div>
                <p class="text-xs text-[var(--fg-muted)] leading-relaxed">{r.summary}</p>
                {r.areas.length > 0 && (
                  <div class="flex flex-wrap gap-1.5 pt-1">
                    {r.areas.map((a) => (
                      <span key={a} class="text-[11px] font-mono rounded-full bg-stone-200/70 dark:bg-stone-800 px-2 py-0.5">
                        {a}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {broadRead.topPriorities.length > 0 && (
        <div class="space-y-2.5">
          <h2 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Top Priorities</h2>
          <div class="space-y-2">
            {broadRead.topPriorities.map((p) => (
              <div key={p.title} class="rounded-xl bg-stone-100/80 dark:bg-stone-900/80 p-4 flex items-start justify-between gap-4">
                <div class="space-y-0.5">
                  <div class="text-sm font-medium">{p.title}</div>
                  <div class="text-xs text-[var(--fg-muted)]">{p.why}</div>
                </div>
                {p.batchId && (
                  <span class="text-xs font-mono shrink-0 rounded-full bg-stone-200/70 dark:bg-stone-800 px-2.5 py-1">
                    {p.batchId}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {broadRead.cleanCuts.length > 0 && (
        <div class="space-y-2.5">
          <h2 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">
            Clean Cuts — Biggest First ({broadRead.cleanCuts.length})
          </h2>
          <div class="space-y-2">
            {broadRead.cleanCuts.map((c, idx) => {
              const key = `clean-${idx}-${c.what}`;
              return (
                <div key={key} class="rounded-xl bg-stone-100/80 dark:bg-stone-900/80 p-4 flex items-start justify-between gap-4">
                  <div class="space-y-1 min-w-0">
                    <div class="flex flex-wrap items-center gap-2 text-sm">
                      <span class={`text-[11px] font-mono px-2 py-0.5 rounded-full ${TAG_STYLE[c.tag] ?? ""}`}>
                        {c.tag}:
                      </span>
                      <span class="font-medium">{c.what}</span>
                      <span class="text-xs font-mono text-[var(--fg-muted)]">
                        -{c.estimatedLines} lines{formatDepDelta(c.estimatedDeps)}
                      </span>
                    </div>
                    <div class="text-xs text-[var(--fg-muted)]">Replacement: {c.replacement}</div>
                    {c.paths.length > 0 && <div class="text-[11px] font-mono text-[var(--fg-muted)]">{c.paths.join(", ")}</div>}
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyCut(key, c)}
                    class="shrink-0 rounded-full bg-stone-200/80 dark:bg-stone-800 px-3 py-1 text-xs hover:bg-stone-300/70 dark:hover:bg-stone-700 transition"
                  >
                    {copiedKey === key ? "Copied" : "Copy cut"}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {broadRead.needsOwnerDecision.length > 0 && (
        <div class="space-y-2.5">
          <h2 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">
            Needs Owner Decision ({broadRead.needsOwnerDecision.length})
          </h2>
          <div class="space-y-2">
            {broadRead.needsOwnerDecision.map((c, idx) => (
              <div key={`dec-${idx}-${c.what}`} class="rounded-xl bg-amber-500/10 p-4 space-y-1">
                <div class="flex flex-wrap items-center gap-2 text-sm">
                  <span class={`text-[11px] font-mono px-2 py-0.5 rounded-full ${TAG_STYLE[c.tag] ?? ""}`}>
                    {c.tag}:
                  </span>
                  <span class="font-medium">{c.what}</span>
                  <span class="text-xs font-mono text-[var(--fg-muted)]">
                    -{c.estimatedLines} lines{formatDepDelta(c.estimatedDeps)}
                  </span>
                </div>
                <div class="text-xs text-[var(--fg-muted)]">Replacement: {c.replacement}</div>
                <div class="text-xs text-amber-800 dark:text-amber-200">Reverses: {c.writtenDecision}</div>
                {c.paths.length > 0 && <div class="text-[11px] font-mono text-[var(--fg-muted)]">{c.paths.join(", ")}</div>}
              </div>
            ))}
          </div>
        </div>
      )}

      {broadRead.e2eGaps.length > 0 && (
        <div class="space-y-2.5">
          <h2 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Cross-Area E2E Gaps</h2>
          <div class="space-y-2">
            {broadRead.e2eGaps.map((g) => (
              <div key={g.flow} class="rounded-xl bg-stone-100/80 dark:bg-stone-900/80 p-4 space-y-1">
                <div class="text-sm font-medium">{g.flow}</div>
                <div class="text-xs text-[var(--fg-muted)]">{g.gap}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {(broadRead.lookedAtAndKept.length > 0 || broadRead.limits) && (
        <div class="rounded-xl bg-stone-100/60 dark:bg-stone-900/60 p-4 space-y-2 text-xs text-[var(--fg-muted)]">
          {broadRead.lookedAtAndKept.length > 0 && (
            <div class="space-y-1">
              <div class="uppercase tracking-wider font-medium">Looked At & Kept</div>
              {broadRead.lookedAtAndKept.map((k) => (
                <div key={k.subject}>
                  <span class="font-medium text-stone-800 dark:text-stone-200">{k.subject}:</span> {k.why}
                </div>
              ))}
            </div>
          )}
          {broadRead.limits && <div>Limits: {broadRead.limits}</div>}
        </div>
      )}

      {markers.length > 0 && (
        <div class="space-y-2">
          <h2 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">
            Ponytail Debt Markers ({markers.length} · {markers.filter((m) => !m.hasTrigger).length} no-trigger)
          </h2>
          <div class="space-y-1.5">
            {markers.map((m) => (
              <div
                key={`${m.file}:${m.line}`}
                class="rounded-xl bg-stone-100/80 dark:bg-stone-900/80 px-4 py-2.5 flex items-center justify-between gap-3 text-xs"
              >
                <span class="font-mono truncate">
                  {m.file}:{m.line} — {m.note}
                </span>
                {!m.hasTrigger && (
                  <span class="shrink-0 rounded-full bg-rose-500/15 text-rose-700 dark:text-rose-300 px-2 py-0.5 text-[10px] font-mono">
                    no-trigger
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
