import type { StaticFinding } from "../../../src/core/schemas";
import type { MergedCriterion } from "../../../src/core/scoreboard-schema";
import { gradeBadgeClass, modalBackdropKeyDown, useDialogFocus } from "../styles";

interface CellModalProps {
  criterion: MergedCriterion;
  staticFindings: StaticFinding[];
  onClose: () => void;
}

export function CellModal({ criterion, staticFindings, onClose }: CellModalProps) {
  const dialogRef = useDialogFocus(onClose);

  const gradeClass = gradeBadgeClass(criterion.grade);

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
        class="w-full max-w-4xl max-h-[88vh] overflow-y-auto overscroll-contain rounded-[28px] bg-[var(--surface-raised)] text-[var(--fg)] p-8 sm:p-10 shadow-[0_40px_120px_-30px_rgb(15_17_20/0.45)] space-y-7 focus-visible:outline-none"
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
              class={`w-12 h-12 rounded-[14px] inline-flex items-center justify-center text-xl font-semibold ${gradeClass}`}
            >
              {criterion.grade ?? "?"}
            </span>
            <button
              type="button"
              onClick={onClose}
              class="px-3 py-1.5 rounded-full text-xs text-[var(--fg)] bg-stone-200/70 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 transition"
            >
              Close
            </button>
          </div>
        </div>

        <section class="space-y-2">
          <h3 class="section-label">Clause Ladder</h3>
          <div class="space-y-2">
            {Object.entries(criterion.checks).map(([clauseId, passed]) => {
              const failing = criterion.failingClauses.find((f) => f.id === clauseId);
              const quotes = criterion.quotesByClause[clauseId] ?? [];
              return (
                <div key={clauseId} class="rounded-xl bg-stone-100/80 dark:bg-stone-800/60 p-4 space-y-2">
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-mono text-xs">{clauseId}</span>
                    <span
                      class={`text-xs px-2 py-0.5 rounded-full ${
                        passed === true
                          ? "bg-good-500/15 text-good-700 dark:text-good-300"
                          : passed === false
                            ? "bg-bad-500/15 text-bad-700 dark:text-bad-300"
                            : "bg-stone-200 dark:bg-stone-700 text-[var(--fg-muted)]"
                      }`}
                    >
                      {passed === true ? "pass" : passed === false ? "fail" : "unscored"}
                    </span>
                  </div>
                  {failing && <p class="text-sm text-stone-700 dark:text-stone-300">{failing.ask}</p>}
                  {quotes.length > 0 && (
                    <div class="space-y-1.5 pt-1">
                      {quotes.map((q, idx) => (
                        <div
                          key={`${q.file}-${idx}`}
                          class="text-xs font-mono bg-stone-200/60 dark:bg-stone-950/60 rounded-lg p-2.5"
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

        {(criterion.a || criterion.b) && (
          <section class="grid grid-cols-1 md:grid-cols-2 gap-4">
            {criterion.a && (
              <div class="rounded-xl bg-stone-100/80 dark:bg-stone-800/60 p-4 space-y-1.5">
                <div class="section-label">Slot A · {criterion.a.grade ?? "—"}</div>
                <p class="text-sm text-stone-700 dark:text-stone-300">{criterion.a.why}</p>
                {criterion.a.fix && <p class="text-xs text-[var(--fg-muted)]">Fix: {criterion.a.fix}</p>}
              </div>
            )}
            {criterion.b && (
              <div class="rounded-xl bg-stone-100/80 dark:bg-stone-800/60 p-4 space-y-1.5">
                <div class="section-label">Slot B · {criterion.b.grade ?? "—"}</div>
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
                  class="rounded-lg bg-stone-100/80 dark:bg-stone-800/60 px-3 py-2 text-xs"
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
