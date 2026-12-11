import { useEffect } from "preact/hooks";
import type { MergedCriterion, StaticFinding } from "../types";

interface CellModalProps {
  criterion: MergedCriterion;
  staticFindings: StaticFinding[];
  onClose: () => void;
}

const GRADE_STYLE: Record<string, string> = {
  A: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  B: "bg-teal-500/15 text-teal-700 dark:text-teal-300",
  C: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  D: "bg-orange-500/15 text-orange-700 dark:text-orange-300",
  E: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
};

export function CellModal({ criterion, staticFindings, onClose }: CellModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const gradeClass = criterion.grade
    ? (GRADE_STYLE[criterion.grade] ?? "bg-stone-200 text-stone-700")
    : "bg-stone-200/70 text-[var(--fg-muted)] dark:bg-stone-800 dark:text-stone-400";

  return (
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/35 backdrop-blur-md p-6"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        class="w-full max-w-3xl max-h-[85vh] overflow-y-auto rounded-2xl bg-[var(--surface)] text-[var(--fg)] p-8 shadow-2xl space-y-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div class="flex items-start justify-between gap-4">
          <div class="space-y-1">
            <div class="text-xs uppercase tracking-wider text-[var(--fg-muted)] dark:text-stone-400">
              {criterion.area} · {criterion.angle}
            </div>
            <h2 class="text-xl font-medium tracking-tight">{criterion.question}</h2>
            <div class="text-xs font-mono text-stone-600 dark:text-stone-400">{criterion.id}</div>
          </div>
          <div class="flex items-center gap-3">
            <span class={`px-3 py-1 rounded-full text-sm font-semibold ${gradeClass}`}>
              {criterion.grade ?? "—"}
            </span>
            <button
              type="button"
              onClick={onClose}
              class="px-3 py-1.5 rounded-full text-xs bg-stone-200/70 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 transition"
            >
              Close
            </button>
          </div>
        </div>

        <section class="space-y-2">
          <h3 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Clause Ladder</h3>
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
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                          : passed === false
                            ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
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
                        <div key={`${q.file}-${idx}`} class="text-xs font-mono bg-stone-200/60 dark:bg-stone-950/60 rounded-lg p-2.5">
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
                <div class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Slot A · {criterion.a.grade ?? "—"}</div>
                <p class="text-sm text-stone-700 dark:text-stone-300">{criterion.a.why}</p>
                {criterion.a.fix && <p class="text-xs text-[var(--fg-muted)]">Fix: {criterion.a.fix}</p>}
              </div>
            )}
            {criterion.b && (
              <div class="rounded-xl bg-stone-100/80 dark:bg-stone-800/60 p-4 space-y-1.5">
                <div class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Slot B · {criterion.b.grade ?? "—"}</div>
                <p class="text-sm text-stone-700 dark:text-stone-300">{criterion.b.why}</p>
                {criterion.b.fix && <p class="text-xs text-[var(--fg-muted)]">Fix: {criterion.b.fix}</p>}
              </div>
            )}
          </section>
        )}

        {staticFindings.length > 0 && (
          <section class="space-y-2">
            <h3 class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">
              Static Findings ({staticFindings.length})
            </h3>
            <div class="space-y-1.5">
              {staticFindings.slice(0, 12).map((f, i) => (
                <div key={`${f.file}-${f.line}-${i}`} class="rounded-lg bg-stone-100/80 dark:bg-stone-800/60 px-3 py-2 text-xs">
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
