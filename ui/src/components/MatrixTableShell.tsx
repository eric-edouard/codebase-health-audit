import type { ComponentChildren } from "preact";

interface MatrixTableShellProps {
  areas: string[];
  angles: string[];
  renderCell: (area: string, angle: string) => ComponentChildren;
}

interface TileDot {
  id: string;
  title: string;
  class: string;
}

interface GradeTileProps {
  cellId: string;
  label: string;
  tone: string;
  dots: TileDot[];
  title: string;
  ariaLabel: string;
  /** Changing this replays the settle animation (live state or grade changes). */
  settleKey?: string;
  muted?: boolean;
  emphasized?: boolean;
  defect?: boolean;
  onSelect: () => void;
}

/** One matrix cell, shared by the live run and the report: grade tile plus its clause dots. */
export function GradeTile({
  cellId,
  label,
  tone,
  dots,
  title,
  ariaLabel,
  settleKey,
  muted,
  emphasized,
  defect,
  onSelect,
}: GradeTileProps) {
  return (
    <button
      type="button"
      data-cell={cellId}
      aria-label={ariaLabel}
      onClick={onSelect}
      title={title}
      class={`group w-full flex flex-col items-center gap-1.5 transition duration-300 ${
        muted ? "opacity-35 saturate-50 hover:opacity-90 hover:saturate-100" : ""
      }`}
    >
      <span
        key={settleKey}
        class={`relative w-full min-w-11 h-11 text-sm font-semibold tabular-nums inline-flex items-center justify-center transition duration-200 ease-out group-hover:scale-[1.04] group-active:scale-95 ${tone} ${
          settleKey ? "animate-settle" : ""
        } ${emphasized ? "ring-2 ring-offset-2 ring-offset-[var(--surface)] ring-stone-400/50 dark:ring-stone-500/60" : ""}`}
      >
        {label}
        {defect && (
          <span
            title="Confirmed defect"
            class="absolute -top-1 -right-1 w-2.5 h-2.5 bg-bad-500 ring-2 ring-[var(--surface)]"
          />
        )}
      </span>
      {dots.length > 0 && (
        <span class="flex items-center gap-[3px]">
          {dots.map((d) => (
            <span key={d.id} title={d.title} class={`w-2 h-2 ${d.class}`} />
          ))}
        </span>
      )}
    </button>
  );
}

/** Compact heatmap shell used by both LiveRunView and ReaderView; area column and angle header stay pinned. */
export function MatrixTableShell({ areas, angles, renderCell }: MatrixTableShellProps) {
  return (
    <div class="overflow-x-auto -mx-2 px-2 pb-2">
      <table class="w-full border-separate border-spacing-x-1 border-spacing-y-1.5">
        <thead>
          <tr class="text-xs text-[var(--fg-muted)]">
            <th class="sticky left-0 z-10 w-px bg-[var(--surface)] pr-5" />
            {angles.map((a) => (
              <th key={a} class="h-24 md:h-auto px-0 pb-2 font-medium align-bottom text-center">
                <span class="inline-block [writing-mode:vertical-rl] rotate-180 md:[writing-mode:horizontal-tb] md:rotate-0 whitespace-nowrap">
                  {a}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {areas.map((area, row) => (
            <tr key={area} class="group/row">
              <td class="sticky left-0 z-10 bg-[var(--surface)] pr-5 text-[15px] align-top pt-2.5 font-medium whitespace-nowrap transition-colors group-hover/row:text-[var(--fg)] text-stone-700 dark:text-stone-300">
                {area}
              </td>
              {angles.map((angle, col) => (
                <td key={angle} class="text-center align-top" style={{ "--i": row + col }}>
                  {renderCell(area, angle) ?? (
                    <span class="flex w-full h-11 items-center justify-center bg-stone-100/60 dark:bg-stone-900/50 text-stone-300 dark:text-stone-700">
                      ·
                    </span>
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
