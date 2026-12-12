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

interface LiveHeaderProps {
  repoSlug: string;
  runId: string;
  live: LiveState;
  nowMs: number;
  connection: string;
}

function TokensCard({ usage, running }: { usage: LiveState["usage"]; running: boolean }) {
  if (usage?.incomplete) return <p>Usage incomplete. Some calls did not report totals.</p>;
  if (!usage) {
    return (
      <div class="glass px-4 py-3 flex items-center justify-between text-xs text-[var(--fg-muted)]">
        <span>Tokens</span>
        <span class={running ? "animate-breathe" : ""}>waiting for first scorer…</span>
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

export function LiveHeader({ repoSlug, runId, live, nowMs, connection }: LiveHeaderProps) {
  const p = computeLiveProgress(live);
  const elapsed = live.startedAtMs ? nowMs - live.startedAtMs : null;
  const estimate = live.estimates?.totalMs;
  const graph = live.graphStats;
  const counts = [
    ["Areas", p.doneAreas, p.totalAreas],
    ["Checks", p.doneBlocks, p.totalBlocks],
    ["Scorer calls", p.doneScorers, p.expectedScorers],
  ] as const;
  return (
    <header class="space-y-4">
      <div class="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <h1>
          <strong>{repoSlug}</strong> / {live.resolvedRunId ?? runId}
        </h1>
        <span role="status">
          {connection} {p.stalled && live.lastEventAt && "· Possibly stalled"}
        </span>
      </div>
      <div class="flex flex-wrap justify-between items-end gap-2">
        <div aria-live="polite">
          <h2 class="text-3xl font-semibold capitalize">
            {live.terminal ?? (live.phase === "done" ? "Finishing" : live.phase)}
          </h2>
          <p>{live.phaseDetail}</p>
        </div>
        <div class="text-sm tabular-nums">
          {elapsed !== null && <>Elapsed {duration(elapsed)} · </>}
          {live.terminal && live.lastEventAt
            ? `Ended ${new Date(live.lastEventAt).toLocaleString()}`
            : p.activityAgeMs !== null
              ? `Last event ${duration(p.activityAgeMs)} ago`
              : "Awaiting first event"}
          {!!estimate && !live.terminal && <p class="muted">Estimated total {duration(estimate)}</p>}
        </div>
      </div>
      {live.runError && (
        <p role="alert" class="text-bad-700 dark:text-bad-300">
          {live.runError}
        </p>
      )}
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
              {live.eventLog
                .filter(
                  (e) =>
                    e.type === "phase.changed" && e.phase === s.phase && Date.parse(e.at) === s.startedAtMs,
                )
                .map((e) => e.type === "phase.changed" && <p key={e.at}>{e.detail}</p>)}
            </details>
          </li>
        ))}
      </ol>
      <div class="flex flex-wrap gap-4 text-sm tabular-nums">
        {counts.map(
          ([label, n, total]) =>
            total > 0 && (
              <label key={label} class="grow">
                {label} finished{" "}
                <strong>
                  {n}/{total}
                </strong>
                <progress class="block w-full h-2" value={n} max={total} />
              </label>
            ),
        )}
      </div>
      {p.failedScorers > 0 && <p role="status">{p.failedScorers} scorer calls failed</p>}
      <details>
        <summary>Models and usage</summary>
        <div class="grid md:grid-cols-2 gap-2">
          <div class="glass p-4 space-y-1">
            <ModelRow label="Scorer A" model={live.models?.scorerA} />
            <ModelRow label="Scorer B" model={live.models?.scorerB} />
            {live.models?.broad && <ModelRow label="Broad" model={live.models.broad} />}
          </div>
          {Object.values(live.jobs).some((j) => j.status === "failed") ? (
            <p>Failed call usage may be unknown.</p>
          ) : (
            <TokensCard usage={live.usage} running={!live.terminal} />
          )}
        </div>
      </details>
      <Measurements items={Object.values(live.measurements)} nowMs={nowMs} />
    </header>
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
