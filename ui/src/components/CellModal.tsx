import { GRADES } from "../../../src/core/grades";
import type { StaticFinding } from "../../../src/core/schemas";
import type { MergedCriterion, StoredScoreboard } from "../../../src/core/scoreboard-schema";
import { scorerLabel } from "../../../src/shared/live-progress";
import type { AuditEvent, RunListEntry } from "../../../src/shared/types";
import { gradeBadgeClass, modalBackdropKeyDown, useDialogFocus } from "../styles";
import { missingReason } from "./coverage";
import { FixedLineagePill, LineagePill } from "./LineagePill";
import { EvidenceTimeline } from "./LiveCellModal";

interface CellModalProps {
  events: AuditEvent[];
  batches: { id: string; title: string }[];
  openBatch: (id: string) => void;
  criterion: MergedCriterion;
  models?: StoredScoreboard["models"];
  currentRunId?: string;
  runs?: readonly RunListEntry[];
  onJumpToRun?: (runId: string) => void;
  staticFindings: StaticFinding[];
  onClose: () => void;
}

function MeasuredSection({ criterion }: { criterion: MergedCriterion }) {
  const m = criterion.measured;
  if (!m) {
    return (
      <section class="space-y-2">
        <h3 class="section-label">Measured Check</h3>
        <div class="bg-stone-100/80 dark:bg-stone-800/60 p-4 text-sm text-[var(--fg-muted)]">
          Graded deterministically from a command measurement (no clause ladder). Re-run to capture the exact
          measured value, thresholds, and command.
        </div>
      </section>
    );
  }
  const thresholds = GRADES.filter((g) => g in m.max);
  return (
    <section class="space-y-2">
      <h3 class="section-label">Measured Check</h3>
      <div class="bg-stone-100/80 dark:bg-stone-800/60 p-4 space-y-3">
        <div class="flex flex-wrap items-baseline justify-between gap-3">
          <div class="flex items-baseline gap-2.5 tabular-nums">
            <span class="text-2xl font-semibold">{m.value}</span>
            <span class="text-xs text-[var(--fg-muted)]">measured value</span>
          </div>
          {thresholds.length > 0 && (
            <div class="flex flex-wrap items-center gap-1.5 text-xs font-mono tabular-nums">
              {thresholds.map((g) => (
                <span
                  key={g}
                  class={`px-2 py-0.5 ${
                    criterion.grade === g
                      ? gradeBadgeClass(g)
                      : "bg-stone-200/70 dark:bg-stone-900/70 text-[var(--fg-muted)]"
                  }`}
                >
                  {g} ≤ {m.max[g]}
                </span>
              ))}
            </div>
          )}
        </div>
        <div class="text-xs font-mono bg-stone-200/60 dark:bg-stone-950/60 px-3 py-2 text-stone-700 dark:text-stone-300 overflow-x-auto">
          {m.command}
        </div>
      </div>
    </section>
  );
}

function CriterionFlags({ criterion }: { criterion: MergedCriterion }) {
  const neutral = "bg-stone-200/80 dark:bg-stone-800 text-[var(--fg-muted)]";
  const flags: { label: string; tone: string }[] = [];
  if (criterion.trend === "carried") {
    flags.push({
      label: "Carried from previous run",
      tone: neutral,
    });
  }
  if (criterion.disputed) {
    flags.push({
      label: "Disputed · scorers differed by 2+ grades",
      tone: "bg-warn-500/15 text-warn-800 dark:text-warn-200",
    });
  }
  if (criterion.single) {
    flags.push({
      label: "Single-source grade",
      tone: "bg-warn-500/15 text-warn-800 dark:text-warn-200",
    });
  }
  if (criterion.threshold) flags.push({ label: `B threshold · ${criterion.threshold}`, tone: neutral });
  if (criterion.grade === null || Object.keys(criterion.gaps ?? {}).length) {
    flags.push({
      label: missingReason(criterion),
      tone: "bg-bad-500/15 text-bad-700 dark:text-bad-300",
    });
  }
  if (flags.length === 0) return null;
  return (
    <div class="flex flex-wrap gap-2">
      {flags.map((f) => (
        <span key={f.label} class={`px-2.5 py-1 text-xs font-medium ${f.tone}`}>
          {f.label}
        </span>
      ))}
    </div>
  );
}

function DefectsSection({
  defects,
  currentRunId,
  runs,
  onJumpToRun,
}: {
  defects: MergedCriterion["defects"];
  currentRunId?: string;
  runs: readonly RunListEntry[];
  onJumpToRun?: (runId: string) => void;
}) {
  if (defects.length === 0) return null;
  return (
    <section class="space-y-2">
      <h3 class="section-label">Defects ({defects.length})</h3>
      <div class="space-y-2">
        {defects.map((d, i) => (
          <div key={`${d.file}-${i}`} class="bg-bad-500/10 p-4 space-y-1.5">
            <div class="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
              <span class="text-bad-700 dark:text-bad-300 font-medium">{d.file}</span>
              <span class="flex items-center gap-2 text-[var(--fg-muted)]">
                <LineagePill
                  lineage={d.lineage}
                  currentRunId={currentRunId}
                  runs={runs}
                  onJumpToRun={onJumpToRun}
                />
                <span>{d.confirmed ? "confirmed defect" : `reported by scorer ${d.slot.toUpperCase()}`}</span>
              </span>
            </div>
            <p class="text-sm text-[var(--fg)]">{d.harm}</p>
            {d.text && (
              <div class="text-xs font-mono bg-stone-200/60 dark:bg-stone-950/60 p-2 text-stone-700 dark:text-stone-300 whitespace-pre-wrap">
                {d.text}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function ResolvedClausesSection({
  resolvedClauses,
  runs,
  onJumpToRun,
}: {
  resolvedClauses: MergedCriterion["resolvedClauses"];
  runs: readonly RunListEntry[];
  onJumpToRun?: (runId: string) => void;
}) {
  if (!resolvedClauses || resolvedClauses.length === 0) return null;
  return (
    <section class="space-y-2">
      <h3 class="section-label text-good-700 dark:text-good-300">
        Fixed in This Audit ({resolvedClauses.length})
      </h3>
      <div class="space-y-1.5">
        {resolvedClauses.map((rc) => (
          <div
            key={rc.id}
            class="bg-good-500/10 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
          >
            <span class="font-mono">
              <span class="text-[var(--fg-muted)] mr-1.5">[{rc.tier}]</span>
              {rc.id}
            </span>
            <FixedLineagePill firstSeenRunId={rc.firstSeenRunId} runs={runs} onJumpToRun={onJumpToRun} />
            <p class="basis-full text-sm text-[var(--fg)]">{rc.ask}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

export function CellModal({
  criterion,
  events,
  batches,
  openBatch,
  models,
  currentRunId,
  runs = [],
  onJumpToRun,
  staticFindings,
  onClose,
}: CellModalProps) {
  const dialogRef = useDialogFocus(onClose);
  const gradeClass = gradeBadgeClass(criterion.grade);
  const checkEntries = Object.entries(criterion.checks);

  return (
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/25 dark:bg-black/50 backdrop-blur-lg backdrop-saturate-150 p-4 sm:p-8"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={modalBackdropKeyDown(onClose)}
      role="dialog"
      aria-modal="true"
      aria-labelledby="cell-modal-title"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        style={{ viewTransitionName: "cell" }}
        class="w-full max-w-4xl max-h-[88vh] overflow-y-auto overscroll-contain bg-[var(--surface-raised)] text-[var(--fg)] p-8 sm:p-10 space-y-7 focus-visible:outline-none"
      >
        <div class="flex items-start justify-between gap-6">
          <div class="space-y-1.5 min-w-0 flex-1">
            <div class="section-label">
              {criterion.area} · {criterion.angle}
            </div>
            <h2
              id="cell-modal-title"
              class="text-2xl font-semibold tracking-[-0.02em] leading-snug text-balance"
            >
              {criterion.question}
            </h2>
            <div class="text-xs font-mono text-stone-600 dark:text-stone-400">{criterion.id}</div>
          </div>
          <div class="flex items-center gap-3">
            <span
              class={`w-12 h-12 inline-flex items-center justify-center text-xl font-semibold ${gradeClass}`}
            >
              {criterion.grade ?? "?"}
            </span>
            <button
              type="button"
              onClick={onClose}
              class="px-3 py-1.5 text-xs text-[var(--fg)] bg-stone-200/70 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 transition"
            >
              Close
            </button>
          </div>
        </div>

        <CriterionFlags criterion={criterion} />
        {batches.map((b) => (
          <button type="button" class="audit-row" key={b.id} onClick={() => openBatch(b.id)}>
            Open fix batch · {b.title}
          </button>
        ))}
        <EvidenceTimeline events={events} id={criterion.id} />

        <DefectsSection
          defects={criterion.defects}
          currentRunId={currentRunId}
          runs={runs}
          onJumpToRun={onJumpToRun}
        />

        <ResolvedClausesSection
          resolvedClauses={criterion.resolvedClauses}
          runs={runs}
          onJumpToRun={onJumpToRun}
        />

        {checkEntries.length > 0 ? (
          <section class="space-y-2">
            <h3 class="section-label">Clause Ladder</h3>
            <div class="space-y-2">
              {checkEntries.map(([clauseId, passed]) => {
                const failing = criterion.failingClauses.find((f) => f.id === clauseId);
                const quotes = criterion.quotesByClause[clauseId] ?? [];
                return (
                  <div key={clauseId} class="bg-stone-100/80 dark:bg-stone-800/60 p-4 space-y-2">
                    <div class="flex items-center justify-between gap-2">
                      <span class="font-mono text-xs">{clauseId}</span>
                      <span class="flex items-center gap-1.5">
                        {passed === false && (
                          <LineagePill
                            lineage={criterion.clauseLineage?.[clauseId]}
                            currentRunId={currentRunId}
                            runs={runs}
                            onJumpToRun={onJumpToRun}
                          />
                        )}
                        <span
                          class={`text-xs px-2 py-0.5 ${
                            passed === true
                              ? "bg-good-500/15 text-good-700 dark:text-good-300"
                              : passed === false
                                ? "bg-bad-500/15 text-bad-700 dark:text-bad-300"
                                : "bg-stone-200 dark:bg-stone-700 text-[var(--fg-muted)]"
                          }`}
                        >
                          {passed === true ? "pass" : passed === false ? "fail" : "unscored"}
                        </span>
                      </span>
                    </div>
                    {failing && <p class="text-sm text-stone-700 dark:text-stone-300">{failing.ask}</p>}
                    {quotes.length > 0 && (
                      <div class="space-y-1.5 pt-1">
                        {quotes.map((q, idx) => (
                          <div
                            key={`${q.file}-${idx}`}
                            class="text-xs font-mono bg-stone-200/60 dark:bg-stone-950/60 p-2.5"
                          >
                            <div class="text-[var(--fg-muted)] mb-1">
                              {q.file}
                              {q.line ? `:${q.line}` : ""}
                            </div>
                            <div class="text-stone-800 dark:text-stone-200 whitespace-pre-wrap">{q.text}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ) : (
          <MeasuredSection criterion={criterion} />
        )}

        {(criterion.a || criterion.b) && (
          <section class="grid grid-cols-1 md:grid-cols-2 gap-4">
            {criterion.a && (
              <div class="bg-stone-100/80 dark:bg-stone-800/60 p-4 space-y-1.5">
                <div class="section-label font-mono">
                  {scorerLabel("A", models?.scorerA)} · {criterion.a.grade ?? "—"}
                </div>
                <p class="text-sm text-stone-700 dark:text-stone-300">{criterion.a.why}</p>
                {criterion.a.fix && <p class="text-xs text-[var(--fg-muted)]">Fix: {criterion.a.fix}</p>}
              </div>
            )}
            {criterion.b && (
              <div class="bg-stone-100/80 dark:bg-stone-800/60 p-4 space-y-1.5">
                <div class="section-label font-mono">
                  {scorerLabel("B", models?.scorerB)} · {criterion.b.grade ?? "—"}
                </div>
                <p class="text-sm text-stone-700 dark:text-stone-300">{criterion.b.why}</p>
                {criterion.b.fix && <p class="text-xs text-[var(--fg-muted)]">Fix: {criterion.b.fix}</p>}
              </div>
            )}
          </section>
        )}

        {staticFindings.length > 0 && (
          <section class="space-y-2">
            <h3 class="section-label">Static Findings ({staticFindings.length})</h3>
            <div class="space-y-1.5">
              {staticFindings.slice(0, 12).map((f, i) => (
                <div
                  key={`${f.file}-${f.line}-${i}`}
                  class="bg-stone-100/80 dark:bg-stone-800/60 px-3 py-2 text-xs"
                >
                  <span class="font-mono text-[var(--fg-muted)]">
                    [{f.tool}/{f.rule}] {f.file}:{f.line}
                  </span>{" "}
                  <span class="text-stone-800 dark:text-stone-200">{f.message}</span>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
