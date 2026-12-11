import { formatCostUsd, formatTokens } from "../../../src/shared/policy";
import type { initialLiveState } from "./liveEvents";

type LiveState = ReturnType<typeof initialLiveState>;

const PHASE_STEPS = [
  { id: "snapshot", label: "Snapshot" },
  { id: "static", label: "Static" },
  { id: "graph", label: "Graph" },
  { id: "scoring", label: "Scoring" },
  { id: "checking", label: "Checking" },
  { id: "broad", label: "Broad" },
  { id: "done", label: "Done" },
] as const;

function phaseOrderIndex(phase: string): number {
  if (phase === "starting" || phase === "mapping") return 0;
  return Math.max(
    PHASE_STEPS.findIndex((s) => s.id === phase),
    0,
  );
}

function splitModelId(raw: string | null | undefined): { name: string; account?: string } {
  if (!raw) return { name: "None" };
  const sep = raw.indexOf("::");
  if (sep < 0) return { name: raw };
  return { account: raw.slice(0, sep), name: raw.slice(sep + 2) };
}

type StepStatus = "skipped" | "active" | "done" | "pending";

const STEP_TEXT_CLASS: Record<StepStatus, string> = {
  skipped: "text-stone-400 dark:text-stone-600 line-through",
  active: "bg-live-500/12 text-[var(--fg)] font-medium animate-breathe",
  done: "text-[var(--fg)] font-medium",
  pending: "text-[var(--fg-muted)]",
};

const STEP_DOT_CLASS: Record<StepStatus, string> = {
  skipped: "bg-stone-300 dark:bg-stone-700",
  active: "bg-live-500",
  done: "bg-good-600 dark:bg-good-500",
  pending: "bg-stone-300 dark:bg-stone-700",
};

function resolveStepStatus(
  stepId: string,
  index: number,
  activeIdx: number,
  terminal: LiveState["terminal"],
  skipBroad: boolean,
): StepStatus {
  if (stepId === "broad" && skipBroad) return "skipped";
  if (terminal === "done" || index < activeIdx) return "done";
  if (terminal === null && index === activeIdx) return "active";
  return "pending";
}

function PhaseStepper({
  phase,
  terminal,
  skipBroad,
}: {
  phase: string;
  terminal: LiveState["terminal"];
  skipBroad: boolean;
}) {
  const activeIdx = terminal === "done" ? PHASE_STEPS.length - 1 : phaseOrderIndex(phase);
  return (
    <ol class="flex flex-wrap items-center gap-x-1 gap-y-1.5" aria-label="Audit progress phases">
      {PHASE_STEPS.map((step, i) => {
        const status = resolveStepStatus(step.id, i, activeIdx, terminal, skipBroad);
        return (
          <li key={step.id} class="flex items-center gap-1">
            <span
              class={`inline-flex items-center gap-1.5 px-2 py-0.5 text-xs tabular-nums transition-colors ${STEP_TEXT_CLASS[status]}`}
            >
              <span class={`w-1.5 h-1.5 ${STEP_DOT_CLASS[status]}`} />
              {step.label}
            </span>
            {i < PHASE_STEPS.length - 1 && (
              <span class="text-stone-300 dark:text-stone-700 text-[10px] select-none">/</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** Time or completion progress bar; past an estimate it switches to an indeterminate sweep. */
export function ProgressBar({
  elapsedMs,
  expectedMs,
  ratioOverride,
  compact,
}: {
  elapsedMs?: number;
  expectedMs?: number;
  ratioOverride?: number;
  compact?: boolean;
}) {
  const hasTime = typeof elapsedMs === "number" && typeof expectedMs === "number" && expectedMs > 0;
  const ratio = hasTime ? elapsedMs / expectedMs : (ratioOverride ?? 0);
  const overtime = hasTime && ratio >= 1;
  const pct = Math.min(99, Math.max(ratio > 0 ? 3 : 0, Math.round(ratio * 100)));
  const label = hasTime
    ? overtime
      ? `${Math.round(elapsedMs / 1000)}s · longer than usual`
      : `${Math.round(elapsedMs / 1000)}s / ~${Math.round(expectedMs / 1000)}s`
    : `${pct}%`;

  return (
    <div class={compact ? "space-y-1" : "space-y-1.5"}>
      <div class="relative h-1 w-full bg-stone-200/80 dark:bg-stone-800 overflow-hidden">
        {overtime ? (
          <div class="absolute inset-y-0 w-2/5 bg-warn-500 animate-indeterminate" />
        ) : (
          <div
            class="h-full bg-live-500 transition-[width] duration-700 ease-out"
            style={{ width: `${pct}%` }}
          />
        )}
      </div>
      {!compact && (
        <div
          class={`text-xs tabular-nums transition-colors ${overtime ? "text-warn-600 dark:text-warn-300" : "text-[var(--fg-muted)]"}`}
        >
          {label}
        </div>
      )}
    </div>
  );
}

function ModelRow({
  label,
  model,
  emptyLabel = "—",
}: {
  label: string;
  model: string | null | undefined;
  emptyLabel?: string;
}) {
  const parsed = splitModelId(model);
  return (
    <div class="flex items-baseline justify-between gap-2 text-xs min-w-0">
      <span class="text-[var(--fg-muted)] shrink-0">{label}</span>
      {!model ? (
        <span class="text-stone-400 dark:text-stone-600 truncate">{emptyLabel}</span>
      ) : (
        <span class="font-mono text-[var(--fg)] truncate text-right" title={model}>
          {parsed.name}
          {parsed.account && <span class="text-[10px] text-[var(--fg-muted)] ml-1.5">{parsed.account}</span>}
        </span>
      )}
    </div>
  );
}

interface LiveHeaderProps {
  repoSlug: string;
  runId: string;
  live: LiveState;
  nowMs: number;
}

function isCellDone(c: { grade?: string | null; state: string }): boolean {
  return Boolean(c.grade) || c.state === "settled" || c.state === "failed";
}

function computeProgress(live: LiveState) {
  const cells = Object.values(live.cells);
  const totalBlocks = cells.length;
  const doneBlocks = cells.filter(isCellDone).length;
  const areaNames = live.areas.length > 0 ? live.areas : [...new Set(cells.map((c) => c.area))];
  const totalAreas = areaNames.length;
  const doneAreas = areaNames.filter((a) => {
    const areaCells = cells.filter((c) => c.area === a);
    return areaCells.length > 0 && areaCells.every(isCellDone);
  }).length;
  const jobs = Object.values(live.jobs);
  const doneJobs = jobs.filter((j) => j.status === "done" || j.status === "failed").length;
  const expectedJobs = Math.max(jobs.length, live.totalChunks * 2);
  const blockRatio = totalBlocks > 0 ? doneBlocks / totalBlocks : 0;
  const jobRatio = expectedJobs > 0 ? doneJobs / expectedJobs : 0;
  return { totalAreas, doneAreas, totalBlocks, doneBlocks, ratio: Math.max(blockRatio, jobRatio * 0.9) };
}

function TokensCard({ usage, running }: { usage: LiveState["usage"]; running: boolean }) {
  if (!usage) {
    return (
      <div class="glass px-4 py-3 flex items-center justify-between text-xs text-[var(--fg-muted)]">
        <span>Tokens</span>
        <span class={running ? "animate-breathe" : ""}>waiting for first scorer…</span>
      </div>
    );
  }
  const totalIn = usage.inputTokens + usage.cachedInputTokens;
  return (
    <div class="glass px-4 py-3 flex flex-col justify-between gap-1.5">
      <div class="flex items-baseline justify-between gap-2 tabular-nums">
        <span class="text-base font-semibold">
          {formatTokens(totalIn)}
          <span class="text-xs font-normal text-[var(--fg-muted)] ml-1">in</span>
        </span>
        <span class="text-base font-semibold">
          {formatTokens(usage.outputTokens)}
          <span class="text-xs font-normal text-[var(--fg-muted)] ml-1">out</span>
        </span>
      </div>
      <div class="flex items-baseline justify-between gap-2 text-xs tabular-nums">
        <span class="text-[var(--fg-muted)]">{formatTokens(usage.cachedInputTokens)} cached</span>
        <span class="text-[11px] text-[var(--fg-muted)]/70 font-mono">
          {formatCostUsd(usage.costUsd, usage.estimated)}
        </span>
      </div>
    </div>
  );
}

export function LiveHeader({ repoSlug, runId, live, nowMs }: LiveHeaderProps) {
  const displayRunId = live.resolvedRunId ?? runId;
  const prog = computeProgress(live);
  const running = live.terminal === null;
  const elapsedMs = live.startedAtMs ? Math.max(0, nowMs - live.startedAtMs) : undefined;
  const skipBroad = live.models !== null && !live.models.broad;

  return (
    <header class="space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-2.5 min-w-0">
          <span
            class={`inline-block w-2 h-2 shrink-0 ${
              live.terminal === "done"
                ? "bg-good-600"
                : live.terminal === "failed"
                  ? "bg-bad-600"
                  : "bg-live-500 animate-breathe"
            }`}
          />
          <h1
            style={{ viewTransitionName: "hero" }}
            class="text-xl font-semibold tracking-[-0.02em] truncate"
          >
            {repoSlug}
          </h1>
          <span class="text-xs font-mono text-[var(--fg-muted)] truncate">{displayRunId}</span>
        </div>
        <PhaseStepper phase={live.phase} terminal={live.terminal} skipBroad={skipBroad} />
      </div>

      <div class="grid grid-cols-1 md:grid-cols-3 gap-2.5">
        <div class="glass px-4 py-3 space-y-2">
          <div class="flex items-baseline justify-between gap-2">
            {prog.totalAreas > 0 ? (
              <div class="flex items-baseline gap-2.5 tabular-nums">
                <span class={`text-lg font-semibold ${running ? "animate-breathe" : ""}`}>
                  {prog.doneAreas}
                  <span class="text-stone-400 dark:text-stone-600 font-normal">/{prog.totalAreas}</span>
                </span>
                <span class="text-xs text-[var(--fg-muted)]">areas</span>
                {prog.totalBlocks > 0 && (
                  <>
                    <span class="text-stone-300 dark:text-stone-700">·</span>
                    <span class="text-sm font-medium">
                      {prog.doneBlocks}
                      <span class="text-stone-400 dark:text-stone-600 font-normal">/{prog.totalBlocks}</span>
                    </span>
                    <span class="text-xs text-[var(--fg-muted)]">blocks</span>
                  </>
                )}
              </div>
            ) : (
              <span class="text-sm font-medium text-[var(--fg-muted)] animate-breathe">
                Connecting to live run…
              </span>
            )}
            {live.doneSummary && (
              <span class="text-xs text-good-600 dark:text-good-400">{live.doneSummary}</span>
            )}
          </div>
          {running && (
            <ProgressBar
              elapsedMs={elapsedMs}
              expectedMs={live.estimates?.totalMs}
              ratioOverride={prog.ratio}
              compact
            />
          )}
          <div class="text-xs text-[var(--fg-muted)] tabular-nums truncate">
            {live.graphStats ? (
              <>
                {live.graphStats.fileCount.toLocaleString()} files ·{" "}
                {live.graphStats.edgeCount.toLocaleString()} edges · {live.graphStats.cycleCount} cycles
              </>
            ) : (
              <span class={running ? "animate-breathe" : ""}>{live.phaseDetail}</span>
            )}
          </div>
        </div>

        <div class="glass px-4 py-3 space-y-1">
          <ModelRow label="Scorer A" model={live.models?.scorerA} />
          <ModelRow label="Scorer B" model={live.models?.scorerB} />
          <ModelRow label="Broad" model={live.models?.broad} emptyLabel={live.models ? "No broad" : "—"} />
        </div>

        <TokensCard usage={live.usage} running={running} />
      </div>

      {live.runError && (
        <div class="bg-bad-500/10 text-bad-700 dark:text-bad-300 px-4 py-3 text-sm">{live.runError}</div>
      )}
    </header>
  );
}
