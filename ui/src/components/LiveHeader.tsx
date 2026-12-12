import { computeLiveProgress, type LiveStreamState, splitModelId } from "../../../src/shared/live-progress";
import { formatCostUsd, formatTokens } from "../../../src/shared/policy";

type LiveState = LiveStreamState;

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

function TokensCard({ usage, running }: { usage: LiveState["usage"]; running: boolean }) {
  if (!usage) {
    return (
      <div class="glass px-4 py-3 flex items-center justify-between text-xs text-[var(--fg-muted)]">
        <span>Tokens</span>
        <span class={running ? "animate-breathe" : ""}>
          {running ? "Waiting for usage…" : "Usage unavailable"}
        </span>
      </div>
    );
  }
  const totalIn = usage.inputTokens + usage.cachedInputTokens + usage.cacheWriteTokens;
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

export function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function Progress({
  live,
  nowMs,
  events,
}: {
  live: LiveState;
  nowMs: number;
  events: LiveState["eventLog"];
}) {
  const phases = events.filter((e) => e.type === "phase.changed");
  const p = computeLiveProgress(live, nowMs);
  const elapsed = live.startedAtMs ? nowMs - live.startedAtMs : null;
  const estimate = live.estimates?.totalMs;
  const graph = live.graphStats;
  const counts = [
    ["Areas", p.doneAreas, p.totalAreas],
    ["Checks", p.doneBlocks, p.totalBlocks],
    ["Scorer calls", p.doneScorers, p.expectedScorers],
  ] as const;
  return (
    <details class="progress-strip" open={!live.terminal}>
      <summary>
        {live.terminal === "done" ? "Execution complete" : (live.terminal ?? live.phase)}
        {elapsed !== null && ` · ${duration(elapsed)}`} · {live.stages.length} stages
      </summary>
      <div class="run-summary">
        <progress aria-label="Execution progress" max={1} value={live.terminal === "done" ? 1 : p.ratio} />

        {!live.terminal && elapsed !== null && (
          <span>
            {!estimate
              ? "ETA unavailable"
              : estimate > elapsed
                ? `About ${duration(estimate - elapsed)} left`
                : "Past estimate"}
          </span>
        )}
        {live.terminal && live.lastEventAt && (
          <span>Ended {new Date(live.lastEventAt).toLocaleTimeString()}</span>
        )}
        {p.stalled && live.lastEventAt && <span>Possibly stalled</span>}
        {counts.map(
          ([label, n, total]) =>
            total > 0 && (
              <span key={label}>
                {label} finished {n}/{total}
              </span>
            ),
        )}
      </div>
      {!live.terminal && <p class="muted">{live.phaseDetail}</p>}
      <ol class="stage-track" aria-label="Recorded stages">
        {live.stages.map((s, i) => (
          <li key={s.phase + i} aria-current={s.endedAtMs === undefined ? "step" : undefined}>
            <details>
              <summary>
                {s.phase} · {duration((s.endedAtMs ?? nowMs) - s.startedAtMs)}
              </summary>
              <p>Started {new Date(s.startedAtMs).toLocaleTimeString()}</p>
              {s.endedAtMs !== undefined && <p>Ended {new Date(s.endedAtMs).toLocaleTimeString()}</p>}
              {s.phase === "graph" && graph && (
                <p>
                  {graph.fileCount} files, {graph.edgeCount} edges, {graph.cycleCount} cycles
                </p>
              )}
              {phases
                .filter((e) => e.phase === s.phase && Date.parse(e.at) === s.startedAtMs)
                .map((e) => (
                  <p key={e.at}>{e.detail}</p>
                ))}
            </details>
          </li>
        ))}
      </ol>
    </details>
  );
}

export function Diagnostics({ live, nowMs, partial }: { live: LiveState; nowMs: number; partial: boolean }) {
  return (
    <>
      <details>
        <summary>Models and usage</summary>
        <div class="grid md:grid-cols-2 gap-2">
          <div class="glass p-4 space-y-1">
            <ModelRow label="Scorer A" model={live.models?.scorerA} />
            <ModelRow label="Scorer B" model={live.models?.scorerB} />
            {live.models?.broad && <ModelRow label="Broad" model={live.models.broad} />}
          </div>
          <div>
            {partial && <p>Partial usage · some calls lack totals</p>}
            <TokensCard usage={live.usage} running={!live.terminal} />
          </div>
        </div>
      </details>
      <Measurements items={Object.values(live.measurements)} nowMs={nowMs} />
    </>
  );
}
function Measurements({ items, nowMs }: { items: LiveState["measurements"][string][]; nowMs: number }) {
  if (!items.length) return null;
  const problems = items.filter((m) => m.status === "timeout" || m.status === "failed").length;
  return (
    <details open={items.some((m) => m.status === "running")}>
      <summary>
        Measurements ({items.length}) · {problems} failed or timed out
      </summary>
      {items.map((m) => (
        <div key={m.name} class="audit-row">
          <strong>{m.name}</strong>
          <span>
            {m.status} · {duration(m.durationMs ?? nowMs - m.startedAtMs)} · timeout {duration(m.timeoutMs)}
          </span>
          {m.exitCode != null && <span>Exit {m.exitCode}</span>}
        </div>
      ))}
    </details>
  );
}
