import type { Lineage } from "../../../src/core/lineage-schema";
import type { RunListEntry } from "../../../src/shared/types";
import { shortDate } from "./RunTimeline";

function formatRunLabel(runId: string, runs: readonly RunListEntry[]): { label: string; found: boolean } {
  const hit = runs.find((r) => r.runId === runId);
  return hit ? { label: shortDate(hit.at), found: true } : { label: runId.slice(0, 10), found: false };
}

/** Displays `New` or clickable `Since <audit>` (plain text if the source audit is no longer in history). */
export function LineagePill({
  lineage,
  currentRunId,
  runs,
  onJumpToRun,
}: {
  lineage?: Lineage;
  currentRunId?: string;
  runs: readonly RunListEntry[];
  onJumpToRun?: (runId: string) => void;
}) {
  if (!lineage) return null;
  if (currentRunId && lineage.firstSeenRunId === currentRunId) {
    return (
      <span class="px-1.5 py-0.5 text-[10px] font-mono font-medium bg-live-500/12 text-[var(--fg)] shrink-0">
        New
      </span>
    );
  }
  const { label, found } = formatRunLabel(lineage.firstSeenRunId, runs);
  const text = lineage.unconfirmedCount ? `Since ${label} · not re-confirmed` : `Since ${label}`;
  const cls =
    "px-1.5 py-0.5 text-[10px] font-mono bg-stone-200/80 dark:bg-stone-800 text-[var(--fg-muted)] shrink-0";
  if (found && onJumpToRun) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onJumpToRun(lineage.firstSeenRunId);
        }}
        title={`Jump to audit ${lineage.firstSeenRunId}`}
        class={`${cls} hover:bg-stone-300/80 dark:hover:bg-stone-700 hover:text-[var(--fg)] cursor-pointer transition-colors`}
      >
        {text} ↗
      </button>
    );
  }
  return <span class={cls}>{text}</span>;
}

/** Displays `Fixed` with an optional clickable link back to the audit where the issue was first seen. */
export function FixedLineagePill({
  firstSeenRunId,
  runs,
  onJumpToRun,
}: {
  firstSeenRunId?: string;
  runs: readonly RunListEntry[];
  onJumpToRun?: (runId: string) => void;
}) {
  const origin = firstSeenRunId ? formatRunLabel(firstSeenRunId, runs) : null;
  return (
    <span class="inline-flex items-center gap-1.5 shrink-0">
      <span class="px-1.5 py-0.5 text-[10px] font-mono font-medium bg-good-500/15 text-good-700 dark:text-good-300">
        Fixed
      </span>
      {origin &&
        firstSeenRunId &&
        (origin.found && onJumpToRun ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onJumpToRun(firstSeenRunId);
            }}
            title={`First seen in audit ${firstSeenRunId}`}
            class="px-1.5 py-0.5 text-[10px] font-mono bg-stone-200/70 dark:bg-stone-800 text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer transition-colors"
          >
            from {origin.label} ↗
          </button>
        ) : (
          <span class="px-1.5 py-0.5 text-[10px] font-mono bg-stone-200/70 dark:bg-stone-800 text-[var(--fg-muted)]">
            from {origin.label}
          </span>
        ))}
    </span>
  );
}
