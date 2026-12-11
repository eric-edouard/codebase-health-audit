import type { RunListEntry } from "../../../src/shared/types";

export const shortDate = (iso: string) => iso.slice(0, 16).replace("T", " ");

const ratioOf = (r: RunListEntry) => (r.counted ? r.passing / r.counted : 0);

function ratioTone(r: RunListEntry): string {
  const ratio = ratioOf(r);
  if (ratio >= 0.9) return "bg-good-500";
  if (ratio >= 0.7) return "bg-warn-400";
  return "bg-bad-500";
}

/**
 * Run history as a score line: one point per run of this repo, height and color = pass ratio, score underneath.
 * Hovering previews a run instantly (no transition); clicking locks it into the URL; leaving restores the locked run.
 */
export function RunTimeline({
  runs,
  selectedRun,
  onSelectRun,
  onPreviewRun,
}: {
  runs: RunListEntry[];
  selectedRun: RunListEntry;
  onSelectRun: (run: RunListEntry) => void;
  onPreviewRun: (run: RunListEntry | null) => void;
}) {
  const series = runs.filter((r) => r.repo === selectedRun.repo).reverse();
  if (series.length < 2) return null;
  const x = (i: number) => (i / (series.length - 1)) * 100;
  const y = (r: RunListEntry) => 100 - ratioOf(r) * 100;
  return (
    <nav
      aria-label="Run history"
      class="space-y-1 animate-enter"
      style={{ "--i": 2 }}
      onMouseLeave={() => onPreviewRun(null)}
    >
      <div class="relative h-16 mx-2">
        <svg
          class="absolute inset-0 w-full h-full overflow-visible"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <polyline
            points={series.map((r, i) => `${x(i)},${y(r)}`).join(" ")}
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            vector-effect="non-scaling-stroke"
            class="text-stone-300 dark:text-stone-700"
          />
        </svg>
        {series.map((r, i) => {
          const active = r.runId === selectedRun.runId;
          return (
            <button
              key={r.runId}
              type="button"
              aria-label={`${shortDate(r.at)} · ${r.sha.slice(0, 7)} · ${r.passing}/${r.counted}`}
              aria-current={active}
              onClick={() => onSelectRun(r)}
              onMouseEnter={() => onPreviewRun(r)}
              onFocus={() => onPreviewRun(r)}
              class="absolute -translate-x-1/2 -translate-y-1/2 p-2 group"
              style={{ left: `${x(i)}%`, top: `${y(r)}%` }}
            >
              <span
                class={`block transition-transform duration-150 group-hover:scale-150 ${ratioTone(r)} ${
                  active
                    ? "w-3.5 h-3.5 ring-2 ring-offset-2 ring-offset-[var(--surface)] ring-[var(--fg)]"
                    : "w-2.5 h-2.5"
                }`}
              />
            </button>
          );
        })}
      </div>
      <div class="relative h-5 mx-2 text-[10px] tabular-nums" aria-hidden="true">
        {series.map((r, i) => (
          <span
            key={r.runId}
            class={`absolute -translate-x-1/2 top-1 whitespace-nowrap ${
              r.runId === selectedRun.runId
                ? "font-semibold text-[var(--fg)]"
                : "text-[var(--fg-muted)] max-md:hidden"
            }`}
            style={{ left: `${x(i)}%` }}
          >
            {r.passing}/{r.counted}
          </span>
        ))}
      </div>
      <div class="flex justify-between gap-3 text-xs text-[var(--fg-muted)] tabular-nums">
        <span>{shortDate(series[0]?.at ?? "")}</span>
        <span class="text-[var(--fg)]">
          <span class="font-mono">{selectedRun.sha.slice(0, 7)}</span> · {shortDate(selectedRun.at)}
        </span>
        <span>{shortDate(series[series.length - 1]?.at ?? "")}</span>
      </div>
    </nav>
  );
}
