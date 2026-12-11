import type { ComponentChildren } from "preact";
import { createPortal } from "preact/compat";
import { useRef, useState } from "preact/hooks";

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
  preview?: ComponentChildren;
  onSelect: () => void;
}

interface AnchorPos {
  left: number;
  top: number;
  placeAbove: boolean;
}

function computePopoverAnchor(rect: DOMRect): AnchorPos {
  const cardW = 320;
  const margin = 12;
  const centerX = rect.left + rect.width / 2;
  const clampedLeft = Math.max(margin + cardW / 2, Math.min(window.innerWidth - margin - cardW / 2, centerX));
  const placeAbove = rect.bottom + 260 > window.innerHeight && rect.top > 240;
  return {
    left: clampedLeft,
    top: placeAbove ? rect.top - 10 : rect.bottom + 10,
    placeAbove,
  };
}

/** One matrix cell, shared by the live run and the report: grade tile, tight clause dots, hover preview. */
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
  preview,
  onSelect,
}: GradeTileProps) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [anchor, setAnchor] = useState<AnchorPos | null>(null);

  const cancelClose = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const openPreview = () => {
    cancelClose();
    if (!preview || !btnRef.current) return;
    setAnchor(computePopoverAnchor(btnRef.current.getBoundingClientRect()));
  };

  const scheduleClose = () => {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => setAnchor(null), 140);
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        data-cell={cellId}
        aria-label={ariaLabel}
        onClick={() => {
          cancelClose();
          setAnchor(null);
          onSelect();
        }}
        onMouseEnter={openPreview}
        onMouseLeave={scheduleClose}
        onFocus={openPreview}
        onBlur={scheduleClose}
        title={preview ? undefined : title}
        class={`group w-full flex flex-col items-center gap-1 cursor-pointer transition duration-200 ${
          muted ? "opacity-35 saturate-50 hover:opacity-90 hover:saturate-100" : ""
        }`}
      >
        <span
          key={settleKey}
          class={`relative w-full min-w-11 h-11 text-base font-semibold tracking-tight tabular-nums inline-flex items-center justify-center transition-transform duration-150 ease-out group-hover:scale-[1.08] group-hover:z-20 group-active:scale-95 ${tone} ${
            settleKey ? "animate-settle" : ""
          } ${emphasized ? "ring-2 ring-offset-2 ring-offset-[var(--surface)] ring-stone-400/50 dark:ring-stone-500/60" : ""}`}
        >
          {label}
          {defect && (
            <span
              title="Confirmed defect"
              class="absolute -top-1 -right-1 w-2.5 h-2.5 bg-bad-600 ring-2 ring-[var(--surface)]"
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
      {anchor &&
        preview &&
        createPortal(
          <div
            role="tooltip"
            onMouseEnter={cancelClose}
            onMouseLeave={scheduleClose}
            style={{
              left: `${anchor.left}px`,
              top: `${anchor.top}px`,
              transform: anchor.placeAbove ? "translate(-50%, -100%)" : "translate(-50%, 0)",
            }}
            class="fixed z-50 w-80 pointer-events-auto bg-[var(--surface-raised)] text-[var(--fg)] p-4 shadow-xl shadow-stone-950/15 dark:shadow-black/50 ring-1 ring-stone-900/8 dark:ring-white/10 text-left space-y-3"
          >
            {preview}
          </div>,
          document.body,
        )}
    </>
  );
}

/** Compact heatmap shell used by both LiveRunView and ReaderView; equal-width angle columns and generous row separation. */
export function MatrixTableShell({ areas, angles, renderCell }: MatrixTableShellProps) {
  const minTableWidth = 144 + angles.length * 64;
  return (
    <div class="overflow-x-auto -mx-2 px-2 pb-2">
      <table
        class="w-full table-fixed border-separate border-spacing-x-1.5 border-spacing-y-3.5"
        style={{ minWidth: `${minTableWidth}px` }}
      >
        <colgroup>
          <col class="w-36" />
          {angles.map((a) => (
            <col key={a} />
          ))}
        </colgroup>
        <thead>
          <tr class="text-xs text-[var(--fg-muted)]">
            <th class="sticky left-0 z-10 bg-[var(--surface)] pr-4" />
            {angles.map((a) => (
              <th key={a} class="h-24 md:h-auto px-0 pb-1 font-medium align-bottom text-center">
                <span class="inline-block [writing-mode:vertical-rl] rotate-180 md:[writing-mode:horizontal-tb] md:rotate-0 truncate max-w-full">
                  {a}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {areas.map((area, row) => (
            <tr key={area} class="group/row">
              <td class="sticky left-0 z-10 bg-[var(--surface)] pr-4 text-[15px] align-top pt-2.5 font-medium truncate transition-colors group-hover/row:text-[var(--fg)] text-stone-700 dark:text-stone-300">
                {area}
              </td>
              {angles.map((angle, col) => (
                <td key={angle} class="text-center align-top" style={{ "--i": row + col }}>
                  {renderCell(area, angle) ?? (
                    <span class="flex w-full h-11 items-center justify-center bg-stone-100/70 dark:bg-stone-900/50 text-stone-300 dark:text-stone-700">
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

const SKELETON_ROWS = [0, 1, 2, 3, 4, 5];
const SKELETON_COLS = [0, 1, 2, 3, 4, 5, 6, 7];

/** Flat shimmering matrix placeholder shown while SSE or run details connect. */
export function MatrixSkeleton({ label }: { label: string }) {
  return (
    <section class="space-y-3" aria-busy="true" aria-label={label}>
      <div class="flex items-center justify-between gap-2 section-label">
        <span class="flex items-center gap-2">
          <span class="w-1.5 h-1.5 bg-live-500 animate-breathe" />
          <span>{label}</span>
        </span>
      </div>
      <div class="overflow-hidden">
        <div class="space-y-3.5">
          <div class="grid grid-cols-[9rem_repeat(8,minmax(0,1fr))] gap-x-1.5 pb-1">
            <div />
            {SKELETON_COLS.map((c) => (
              <div key={c} class="h-3 mx-auto w-12 bg-stone-200/70 dark:bg-stone-800/80 live-shimmer" />
            ))}
          </div>
          {SKELETON_ROWS.map((r) => (
            <div key={r} class="grid grid-cols-[9rem_repeat(8,minmax(0,1fr))] gap-x-1.5 items-start">
              <div class="h-4 w-24 mt-3 bg-stone-200/70 dark:bg-stone-800/80 live-shimmer" />
              {SKELETON_COLS.map((c) => {
                const active = (r + c) % 3 !== 2;
                return (
                  <div key={c} class="flex flex-col items-center gap-1">
                    <div
                      class={`w-full h-11 ${
                        active
                          ? "bg-stone-200/75 dark:bg-stone-800/85 live-shimmer"
                          : "bg-stone-100/70 dark:bg-stone-900/50"
                      }`}
                    />
                    {active && (
                      <div class="flex items-center gap-[3px]">
                        <span class="w-2 h-2 bg-stone-200/80 dark:bg-stone-800" />
                        <span class="w-2 h-2 bg-stone-200/80 dark:bg-stone-800" />
                        <span class="w-2 h-2 bg-stone-200/80 dark:bg-stone-800" />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
