import type { TokenUsage } from "../../../src/core/usage";
import type { AuditEvent } from "../../../src/shared/types";
import { modalBackdropKeyDown, useDialogFocus } from "../styles";

interface ClauseDot {
  id: string;
  tier: string;
  status: "pending" | "pass" | "fail" | "running" | "disputed";
}

export interface CellLive {
  area: string;
  angle: string;
  criterionId: string;
  state: string;
  grade?: string | null;
  provisionalGrade?: string | null;
  clauses?: ClauseDot[];
  model?: string;
  detail?: string;
}

export interface JobLive {
  key: string;
  kind: "scorer" | "checker" | "broad";
  model: string;
  status: "running" | "retrying" | "done" | "failed";
  detail: string;
  startedAtMs?: number;
  expectedMs?: number;
  usage?: TokenUsage;
}

interface LiveCellModalProps {
  cell: CellLive;
  stateBadgeClass: string;
  areaJobs: JobLive[];
  cellEvents: AuditEvent[];
  onClose: () => void;
}

export function LiveCellModal({ cell, stateBadgeClass, areaJobs, cellEvents, onClose }: LiveCellModalProps) {
  const dialogRef = useDialogFocus(onClose);

  return (
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/35 backdrop-blur-md p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={modalBackdropKeyDown(onClose)}
      role="dialog"
      aria-modal="true"
      aria-labelledby="live-cell-modal-title"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        class="w-full max-w-2xl max-h-[82vh] overflow-y-auto rounded-2xl bg-[var(--surface)] text-[var(--fg)] p-7 shadow-2xl space-y-5 focus-visible:outline-none"
      >
        <div class="flex items-start justify-between gap-4">
          <div class="space-y-1">
            <div class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">
              {cell.area} · {cell.angle} · Live
            </div>
            <h2 id="live-cell-modal-title" class="text-lg font-medium font-mono">
              {cell.criterionId}
            </h2>
          </div>
          <div class="flex items-center gap-2">
            <span class={`px-3 py-1 rounded-full text-xs font-mono ${stateBadgeClass}`}>
              {cell.grade ??
                (cell.provisionalGrade ? `${cell.provisionalGrade}* · ${cell.state}` : cell.state)}
            </span>
            <button
              type="button"
              onClick={onClose}
              class="px-3 py-1 rounded-full text-xs bg-stone-200/70 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700"
            >
              Close
            </button>
          </div>
        </div>

        {cell.clauses && cell.clauses.length > 0 && (
          <div class="space-y-2">
            <div class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Live Clause States</div>
            <div class="space-y-1.5">
              {cell.clauses.map((cl) => (
                <div
                  key={cl.id}
                  class="rounded-xl bg-stone-100/80 dark:bg-stone-800/60 px-4 py-2.5 flex items-center justify-between text-xs font-mono"
                >
                  <span>
                    <span class="text-stone-600 dark:text-stone-400 mr-2">[{cl.tier}]</span>
                    {cl.id}
                  </span>
                  <span
                    class={
                      cl.status === "pass"
                        ? "text-emerald-600 dark:text-emerald-400"
                        : cl.status === "fail"
                          ? "text-rose-600 dark:text-rose-400"
                          : cl.status === "disputed"
                            ? "text-amber-600 dark:text-amber-400"
                            : "text-stone-600 dark:text-stone-400"
                    }
                  >
                    {cl.status}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {areaJobs.length > 0 && (
          <div class="space-y-2">
            <div class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Active Area Scorers</div>
            <div class="space-y-1.5">
              {areaJobs.map((j) => (
                <div
                  key={j.key}
                  class="rounded-xl bg-stone-100/80 dark:bg-stone-800/60 px-4 py-2.5 flex items-center justify-between text-xs"
                >
                  <span class="font-mono">
                    {j.key} <span class="text-[var(--fg-muted)]">({j.model})</span>
                  </span>
                  <span class="font-mono text-[var(--fg-muted)]">
                    {j.status} · {j.detail}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div class="space-y-2">
          <div class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">
            Live Events ({cellEvents.length})
          </div>
          <div class="max-h-48 overflow-y-auto rounded-xl bg-stone-100/80 dark:bg-stone-950/60 p-3 font-mono text-[11px] text-stone-600 dark:text-stone-400 space-y-1">
            {cellEvents.length === 0 ? (
              <div>Waiting for events on this cell…</div>
            ) : (
              cellEvents.map((e, i) => (
                <div key={`${e.at}-${i}`} class="truncate">
                  {e.at.slice(11, 19)} {e.type}
                  {"state" in e && e.state ? ` · ${e.state}` : ""}
                  {"model" in e && e.model ? ` · ${e.model}` : ""}
                  {"detail" in e && e.detail ? ` · ${e.detail}` : ""}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
