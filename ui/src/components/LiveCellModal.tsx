import type { TokenUsage } from "../../../src/core/usage";
import type { AuditEvent } from "../../../src/shared/types";
import { clauseTextClass, modalBackdropKeyDown, useDialogFocus } from "../styles";
import { ProgressBar } from "./LiveHeader";
import { isAreaScoringDone, type LiveModels, splitModelId } from "./liveEvents";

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
  area?: string;
  slot?: "a" | "b";
  model: string;
  status: "running" | "retrying" | "done" | "failed";
  detail: string;
  startedAtMs?: number;
  expectedMs?: number;
  usage?: TokenUsage;
}

interface SlotSummary {
  slot: "a" | "b";
  modelName: string;
  jobs: JobLive[];
  doneCount: number;
  failedCount: number;
  runningJob?: JobLive;
  expectedChunks: number;
}

function summarizeSlot(
  slot: "a" | "b",
  configuredModel: string | null | undefined,
  areaJobs: JobLive[],
  expectedChunks: number,
): SlotSummary | null {
  const jobs = areaJobs.filter((j) => j.kind === "scorer" && j.slot === slot);
  const rawModel = jobs[0]?.model || configuredModel;
  if (!rawModel && jobs.length === 0) return null;
  return {
    slot,
    modelName: splitModelId(rawModel).name,
    jobs,
    doneCount: jobs.filter((j) => j.status === "done").length,
    failedCount: jobs.filter((j) => j.status === "failed").length,
    runningJob: jobs.find((j) => j.status === "running" || j.status === "retrying"),
    expectedChunks: Math.max(expectedChunks, jobs.length),
  };
}

function slotStatusText(s: SlotSummary): { text: string; tone: string } {
  const finished = s.doneCount + s.failedCount;
  if (s.jobs.length === 0) return { text: "queued", tone: "text-[var(--fg-muted)]" };
  if (s.runningJob) {
    const label = s.expectedChunks > 1 ? `${finished}/${s.expectedChunks}` : s.runningJob.status;
    return { text: label, tone: "text-[var(--fg)] animate-breathe" };
  }
  if (s.failedCount > 0 && s.doneCount === 0)
    return { text: "failed", tone: "text-bad-600 dark:text-bad-400" };
  if (s.failedCount > 0) {
    return {
      text: `${s.doneCount}/${s.expectedChunks} · ${s.failedCount} fail`,
      tone: "text-warn-600 dark:text-warn-400",
    };
  }
  if (s.expectedChunks > 1 && s.doneCount < s.expectedChunks) {
    return { text: `${s.doneCount}/${s.expectedChunks}`, tone: "text-[var(--fg-muted)]" };
  }
  return { text: "done", tone: "text-good-600 dark:text-good-400" };
}

/** Both parallel scorers (A & B) with model name, subtle progress bar, and click-to-jump to job details below. */
export function ScorerStatusPills({
  areaJobs,
  models,
  activeSlots,
  expectedChunks,
  nowMs,
  onFocusJobs,
}: {
  areaJobs: JobLive[];
  models: LiveModels;
  activeSlots?: readonly ("a" | "b")[] | null;
  expectedChunks: number;
  nowMs: number;
  onFocusJobs: (primaryKey: string, highlightKeys: string[]) => void;
}) {
  const showA = !activeSlots || activeSlots.includes("a");
  const showB = !activeSlots || activeSlots.includes("b");
  const slots = [
    showA ? summarizeSlot("a", models?.scorerA, areaJobs, expectedChunks) : null,
    showB ? summarizeSlot("b", models?.scorerB, areaJobs, expectedChunks) : null,
  ].filter((s): s is SlotSummary => s !== null);

  if (slots.length === 0) return null;

  return (
    <div class="space-y-1.5">
      {slots.map((s) => {
        const badge = slotStatusText(s);
        const clickable = s.jobs.length > 0;
        const active = s.runningJob;
        const finished = s.doneCount + s.failedCount;
        const showBar =
          Boolean(active) || (s.expectedChunks > 1 && finished > 0 && finished < s.expectedChunks);
        const ratio = s.expectedChunks > 1 ? finished / s.expectedChunks : undefined;
        return (
          <button
            key={s.slot}
            type="button"
            disabled={!clickable}
            onClick={(e) => {
              e.stopPropagation();
              if (!clickable) return;
              const keys = s.jobs.map((j) => j.key);
              const primary = active?.key ?? keys[0];
              if (primary) onFocusJobs(primary, keys);
            }}
            title={clickable ? "Jump to scorer details below" : "Waiting to start"}
            class={`w-full text-left bg-stone-100/80 dark:bg-stone-800/60 px-2.5 py-1.5 space-y-1 transition-colors ${
              clickable
                ? "hover:bg-stone-200/80 dark:hover:bg-stone-800 cursor-pointer"
                : "opacity-70 cursor-default"
            }`}
          >
            <div class="flex items-center justify-between gap-2 text-[11px] font-mono">
              <span class="flex items-center gap-1.5 min-w-0">
                <span class="px-1 bg-stone-200 dark:bg-stone-700 text-[var(--fg)] font-semibold uppercase shrink-0">
                  {s.slot}
                </span>
                <span class="truncate text-[var(--fg)]">{s.modelName}</span>
              </span>
              <span class={`shrink-0 tabular-nums ${badge.tone}`}>{badge.text}</span>
            </div>
            {showBar && (
              <ProgressBar
                elapsedMs={active?.startedAtMs ? Math.max(0, nowMs - active.startedAtMs) : undefined}
                expectedMs={active?.expectedMs}
                ratioOverride={ratio}
                compact
              />
            )}
          </button>
        );
      })}
    </div>
  );
}

export function liveStatusLabel(
  cell: CellLive,
  areaJobs: JobLive[],
  expectedChunks: number,
  models: LiveModels,
  activeSlots: readonly ("a" | "b")[] | null = null,
): string {
  if (cell.grade) return cell.grade;
  if (cell.provisionalGrade) return `${cell.provisionalGrade} · provisional`;
  if (cell.state === "cross-checking") return "Cross-checking";
  if (cell.state === "failed") return "Failed";
  if (isAreaScoringDone(areaJobs, expectedChunks, models, activeSlots)) return "Scored";
  if (cell.state === "scorer-a" || cell.state === "scorer-b" || areaJobs.some((j) => j.kind === "scorer")) {
    return "Scoring";
  }
  if (cell.state === "static-running") return "Static check";
  return "Queued";
}

interface LiveCellModalProps {
  cell: CellLive;
  stateBadgeClass: string;
  areaJobs: JobLive[];
  models: LiveModels;
  activeSlots: readonly ("a" | "b")[] | null;
  expectedChunks: number;
  nowMs: number;
  cellEvents: AuditEvent[];
  onFocusJobs: (primaryKey: string, highlightKeys: string[]) => void;
  onClose: () => void;
}

export function LiveCellModal({
  cell,
  stateBadgeClass,
  areaJobs,
  models,
  activeSlots,
  expectedChunks,
  nowMs,
  cellEvents,
  onFocusJobs,
  onClose,
}: LiveCellModalProps) {
  const dialogRef = useDialogFocus(onClose);

  return (
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/25 dark:bg-black/50 backdrop-blur-lg backdrop-saturate-150 p-4 sm:p-8"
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
        style={{ viewTransitionName: "cell" }}
        class="w-full max-w-2xl max-h-[88vh] overflow-y-auto overscroll-contain bg-[var(--surface-raised)] text-[var(--fg)] p-8 sm:p-10 space-y-7 focus-visible:outline-none"
      >
        <div class="flex items-start justify-between gap-4">
          <div class="space-y-1">
            <div class="section-label">
              {cell.area} · {cell.angle} · Live
            </div>
            <h2 id="live-cell-modal-title" class="text-lg font-medium font-mono">
              {cell.criterionId}
            </h2>
          </div>
          <div class="flex items-center gap-2">
            <span class={`px-3 py-1 text-xs font-mono ${stateBadgeClass}`}>
              {liveStatusLabel(cell, areaJobs, expectedChunks, models, activeSlots)}
            </span>
            <button
              type="button"
              onClick={onClose}
              class="px-3 py-1 text-xs bg-stone-200/70 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700"
            >
              Close
            </button>
          </div>
        </div>

        <div class="space-y-2">
          <div class="section-label">Parallel Scorers · Click to jump to details</div>
          <ScorerStatusPills
            areaJobs={areaJobs}
            models={models}
            activeSlots={activeSlots}
            expectedChunks={expectedChunks}
            nowMs={nowMs}
            onFocusJobs={onFocusJobs}
          />
        </div>

        {cell.clauses && cell.clauses.length > 0 ? (
          <div class="space-y-2">
            <div class="section-label">Live Clause States</div>
            <div class="space-y-1.5">
              {cell.clauses.map((cl) => (
                <div
                  key={cl.id}
                  class="bg-stone-100/80 dark:bg-stone-800/60 px-4 py-2.5 flex items-center justify-between text-xs font-mono"
                >
                  <span>
                    <span class="text-stone-600 dark:text-stone-400 mr-2">[{cl.tier}]</span>
                    {cl.id}
                  </span>
                  <span class={clauseTextClass(cl.status)}>{cl.status}</span>
                </div>
              ))}
            </div>
          </div>
        ) : (
          cell.grade && (
            <div class="space-y-2">
              <div class="section-label">Measured Check</div>
              <div class="bg-stone-100/80 dark:bg-stone-800/60 px-4 py-3 text-xs text-[var(--fg-muted)]">
                Graded deterministically from its configured command (no clause ladder).
              </div>
            </div>
          )
        )}

        {areaJobs.length > 0 && (
          <div class="space-y-2">
            <div class="section-label">Area Scorer Calls ({areaJobs.length})</div>
            <div class="space-y-1.5">
              {areaJobs.map((j) => (
                <button
                  key={j.key}
                  type="button"
                  onClick={() => onFocusJobs(j.key, [j.key])}
                  class="w-full text-left bg-stone-100/80 dark:bg-stone-800/60 hover:bg-stone-200/80 dark:hover:bg-stone-800 px-4 py-2.5 flex items-center justify-between text-xs cursor-pointer transition-colors"
                >
                  <span class="font-mono">
                    {j.key} <span class="text-[var(--fg-muted)]">({splitModelId(j.model).name})</span>
                  </span>
                  <span class="font-mono text-[var(--fg-muted)]">
                    {j.status} · {j.detail}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div class="space-y-2">
          <div class="section-label">Live Events ({cellEvents.length})</div>
          <div class="max-h-48 overflow-y-auto bg-stone-100/80 dark:bg-stone-950/60 p-3 font-mono text-[11px] text-stone-600 dark:text-stone-400 space-y-1">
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
