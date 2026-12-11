import { useState } from "preact/hooks";
import type { BroadRead } from "../../../src/core/broad-schema";
import type { PonytailMarker } from "../../../src/core/schemas";
import type { RunListEntry } from "../../../src/shared/types";
import { FixedLineagePill, LineagePill } from "./LineagePill";

const TAG_STYLE: Record<string, string> = {
  delete: "bg-bad-500/15 text-bad-700 dark:text-bad-300",
  yagni: "bg-warn-500/15 text-warn-700 dark:text-warn-300",
  shrink: "bg-warn-500/15 text-warn-700 dark:text-warn-300",
  native: "bg-live-500/15 text-live-700 dark:text-live-300",
  stdlib: "bg-good-500/15 text-good-700 dark:text-good-300",
  library: "bg-live-500/15 text-live-700 dark:text-live-300",
};

interface BroadReadSectionProps {
  broadRead: BroadRead;
  broadMeta?: {
    carriedFromRunId?: string;
    carriedFromSha?: string;
    freshCount: number;
    totalCount: number;
  } | null;
  currentRunId?: string;
  runs?: readonly RunListEntry[];
  onJumpToRun?: (runId: string) => void;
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

function CutItem({
  cut,
  writtenDecision,
  currentRunId,
  runs,
  onJumpToRun,
  copied,
  onCopy,
}: {
  cut: BroadRead["cleanCuts"][number];
  writtenDecision?: string;
  currentRunId?: string;
  runs: readonly RunListEntry[];
  onJumpToRun?: (runId: string) => void;
  copied?: boolean;
  onCopy?: () => void;
}) {
  return (
    <div
      class={`p-4 flex items-start justify-between gap-4 ${
        writtenDecision ? "bg-warn-500/10" : "bg-[var(--surface-muted)]"
      }`}
    >
      <div class="space-y-1 min-w-0">
        <div class="flex flex-wrap items-center gap-2 text-sm">
          <span class={`text-[11px] font-mono px-2 py-0.5 ${TAG_STYLE[cut.tag] ?? ""}`}>{cut.tag}:</span>
          <span class="font-medium">{cut.what}</span>
          <span class="text-xs font-mono text-[var(--fg-muted)]">
            -{cut.estimatedLines} lines{formatDepDelta(cut.estimatedDeps)}
          </span>
          <LineagePill
            lineage={cut.lineage}
            currentRunId={currentRunId}
            runs={runs}
            onJumpToRun={onJumpToRun}
          />
        </div>
        <div class="text-xs text-[var(--fg-muted)]">Replacement: {cut.replacement}</div>
        {writtenDecision && (
          <div class="text-xs text-warn-800 dark:text-warn-200">Reverses: {writtenDecision}</div>
        )}
        {cut.paths.length > 0 && (
          <div class="text-[11px] font-mono text-[var(--fg-muted)]">{cut.paths.join(", ")}</div>
        )}
      </div>
      {onCopy && (
        <button
          type="button"
          onClick={onCopy}
          class="shrink-0 bg-stone-200/80 dark:bg-stone-800 px-3 py-1 text-xs hover:bg-stone-300/70 dark:hover:bg-stone-700 transition"
        >
          {copied ? "Copied" : "Copy cut"}
        </button>
      )}
    </div>
  );
}

function ResolvedRisksSection({
  risks,
  runs,
  onJumpToRun,
}: {
  risks: BroadRead["resolvedRisks"];
  runs: readonly RunListEntry[];
  onJumpToRun?: (runId: string) => void;
}) {
  if (risks.length === 0) return null;
  return (
    <details class="space-y-2">
      <summary class="section-label cursor-pointer select-none text-good-700 dark:text-good-300">
        Resolved Risks in This Audit ({risks.length})
      </summary>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2">
        {risks.map((r) => (
          <div key={r.id} class="glass p-4 space-y-1.5 opacity-85">
            <div class="flex items-start justify-between gap-2">
              <span class="text-sm font-medium">{r.title}</span>
              <FixedLineagePill firstSeenRunId={r.firstSeenRunId} runs={runs} onJumpToRun={onJumpToRun} />
            </div>
            <p class="text-xs text-[var(--fg-muted)] leading-relaxed">{r.resolutionNote}</p>
          </div>
        ))}
      </div>
    </details>
  );
}

function SystemicRisksSection({
  risks,
  effectiveRunId,
  runs,
  onJumpToRun,
}: {
  risks: BroadRead["systemicRisks"];
  effectiveRunId?: string;
  runs: readonly RunListEntry[];
  onJumpToRun?: (runId: string) => void;
}) {
  if (risks.length === 0) return null;
  return (
    <div class="space-y-2.5">
      <h2 class="section-label">Systemic Risks</h2>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
        {risks.map((r) => (
          <div key={r.id ?? r.title} class="glass p-5 space-y-2">
            <div class="flex items-start justify-between gap-2">
              <span class="text-sm font-medium">{r.title}</span>
              <div class="flex items-center gap-1.5 shrink-0">
                <LineagePill
                  lineage={r.lineage}
                  currentRunId={effectiveRunId}
                  runs={runs}
                  onJumpToRun={onJumpToRun}
                />
                <span
                  class={`text-[11px] font-medium px-2 py-0.5 ${
                    r.severity === "high"
                      ? "bg-bad-500/15 text-bad-700 dark:text-bad-300"
                      : r.severity === "medium"
                        ? "bg-warn-500/15 text-warn-700 dark:text-warn-300"
                        : "bg-stone-200 dark:bg-stone-800 text-[var(--fg-muted)]"
                  }`}
                >
                  {r.severity}
                </span>
              </div>
            </div>
            <p class="text-xs text-[var(--fg-muted)] leading-relaxed">{r.summary}</p>
            {r.areas.length > 0 && (
              <div class="flex flex-wrap gap-1.5 pt-1">
                {r.areas.map((a) => (
                  <span key={a} class="text-[11px] font-mono bg-stone-200/70 dark:bg-stone-800 px-2 py-0.5">
                    {a}
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function BroadReadSection({
  broadRead,
  broadMeta,
  currentRunId,
  runs = [],
  onJumpToRun,
  markers = [],
}: BroadReadSectionProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const net = broadRead.netSavings;
  const isCarried = Boolean(broadMeta?.carriedFromRunId);
  const effectiveRunId = broadMeta?.carriedFromRunId ?? currentRunId;

  const copyCut = async (key: string, cut: BroadRead["cleanCuts"][number]) => {
    await navigator.clipboard.writeText(formatCutPrompt(cut));
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  return (
    <section class={`space-y-6 ${isCarried ? "opacity-75" : ""}`}>
      <div class="glass p-6 space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="section-label">Global Read</div>
          {broadMeta && (
            <span class="bg-warn-500/15 text-warn-800 dark:text-warn-200 px-2.5 py-0.5 text-[11px] font-mono">
              {broadMeta.carriedFromRunId
                ? `Carried from ${(broadMeta.carriedFromSha ?? broadMeta.carriedFromRunId).slice(0, 8)} · ${broadMeta.freshCount} cell(s) updated since`
                : `Scoped to ${broadMeta.freshCount}/${broadMeta.totalCount} cells`}
            </span>
          )}
        </div>
        <p class="text-lg font-medium tracking-tight">{broadRead.headline}</p>
        {net && (net.cleanLines > 0 || net.withDecisionsLines > 0) && (
          <div class="pt-1 flex flex-wrap gap-2 text-xs font-mono">
            <span class="bg-good-500/15 text-good-700 dark:text-good-300 px-3 py-1">
              clean cuts: -{net.cleanLines} lines{formatDepDelta(net.cleanDeps)}
            </span>
            {net.withDecisionsLines > net.cleanLines && (
              <span class="bg-warn-500/15 text-warn-700 dark:text-warn-300 px-3 py-1">
                with owner decisions: -{net.withDecisionsLines} lines{formatDepDelta(net.withDecisionsDeps)}
              </span>
            )}
          </div>
        )}
      </div>

      <SystemicRisksSection
        risks={broadRead.systemicRisks}
        effectiveRunId={effectiveRunId}
        runs={runs}
        onJumpToRun={onJumpToRun}
      />

      <ResolvedRisksSection risks={broadRead.resolvedRisks} runs={runs} onJumpToRun={onJumpToRun} />

      {broadRead.topPriorities.length > 0 && (
        <div class="space-y-2.5">
          <h2 class="section-label">Top Priorities</h2>
          <div class="space-y-2">
            {broadRead.topPriorities.map((p) => (
              <div key={p.title} class="glass p-4 flex items-start justify-between gap-4">
                <div class="space-y-0.5">
                  <div class="text-sm font-medium">{p.title}</div>
                  <div class="text-xs text-[var(--fg-muted)]">{p.why}</div>
                </div>
                {p.batchId && (
                  <span class="text-xs font-mono shrink-0 bg-stone-200/70 dark:bg-stone-800 px-2.5 py-1">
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
          <h2 class="section-label">Clean Cuts — Biggest First ({broadRead.cleanCuts.length})</h2>
          <div class="space-y-2">
            {broadRead.cleanCuts.map((c, idx) => {
              const key = `clean-${idx}-${c.what}`;
              return (
                <CutItem
                  key={key}
                  cut={c}
                  currentRunId={effectiveRunId}
                  runs={runs}
                  onJumpToRun={onJumpToRun}
                  copied={copiedKey === key}
                  onCopy={() => void copyCut(key, c)}
                />
              );
            })}
          </div>
        </div>
      )}

      {broadRead.needsOwnerDecision.length > 0 && (
        <div class="space-y-2.5">
          <h2 class="section-label">Needs Owner Decision ({broadRead.needsOwnerDecision.length})</h2>
          <div class="space-y-2">
            {broadRead.needsOwnerDecision.map((c, idx) => (
              <CutItem
                key={`dec-${idx}-${c.what}`}
                cut={c}
                writtenDecision={c.writtenDecision}
                currentRunId={effectiveRunId}
                runs={runs}
                onJumpToRun={onJumpToRun}
              />
            ))}
          </div>
        </div>
      )}

      {broadRead.e2eGaps.length > 0 && (
        <div class="space-y-2.5">
          <h2 class="section-label">Cross-Area E2E Gaps</h2>
          <div class="space-y-2">
            {broadRead.e2eGaps.map((g) => (
              <div key={g.flow} class="glass p-4 space-y-1">
                <div class="text-sm font-medium">{g.flow}</div>
                <div class="text-xs text-[var(--fg-muted)]">{g.gap}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {(broadRead.lookedAtAndKept.length > 0 || broadRead.limits) && (
        <div class="glass p-4 space-y-2 text-xs text-[var(--fg-muted)]">
          {broadRead.lookedAtAndKept.length > 0 && (
            <div class="space-y-1">
              <div class="section-label">Looked At & Kept</div>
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
          <h2 class="section-label">
            Ponytail Debt Markers ({markers.length} · {markers.filter((m) => !m.hasTrigger).length}{" "}
            no-trigger)
          </h2>
          <div class="space-y-1.5">
            {markers.map((m) => (
              <div
                key={`${m.file}:${m.line}`}
                class="glass px-4 py-2.5 flex items-center justify-between gap-3 text-xs"
              >
                <span class="font-mono truncate">
                  {m.file}:{m.line} — {m.note}
                </span>
                {!m.hasTrigger && (
                  <span class="shrink-0 bg-bad-500/15 text-bad-700 dark:text-bad-300 px-2 py-0.5 text-[10px] font-mono">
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
