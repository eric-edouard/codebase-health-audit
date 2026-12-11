import { useEffect, useRef } from "preact/hooks";
import type { Grade } from "../../src/core/schemas";

// A/B share the calm teal; C-E step from sand to rust by lightness, so the ramp reads for colorblind eyes too.
const GRADE_STYLE: Record<Grade, string> = {
  A: "bg-good-600 text-white dark:bg-good-500",
  B: "bg-good-100 text-good-800 dark:bg-good-900 dark:text-good-200",
  C: "bg-warn-100 text-warn-800 dark:bg-warn-900 dark:text-warn-200",
  D: "bg-warn-300 text-warn-900 dark:bg-warn-700 dark:text-warn-100",
  E: "bg-bad-500 text-white",
};

export function gradeBadgeClass(grade: Grade | null): string {
  return grade ? GRADE_STYLE[grade] : "bg-stone-200/70 text-stone-500 dark:bg-stone-800 dark:text-stone-400";
}

export function clauseDotClass(status: "pass" | "fail" | "pending" | boolean | null): string {
  if (status === "pass" || status === true) return "bg-good-400";
  if (status === "fail" || status === false) return "bg-bad-500";
  return "bg-stone-300 dark:bg-stone-600";
}

export function clauseLabel(status: "pass" | "fail" | "pending" | boolean | null): string {
  if (status === "pass" || status === true) return "pass";
  if (status === "fail" || status === false) return "fail";
  return "unscored";
}

export function modalBackdropKeyDown(onClose: () => void) {
  return (e: KeyboardEvent) => {
    if (e.key === "Escape") onClose();
  };
}

export function useDialogFocus(onClose: () => void) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    dialogRef.current?.focus();
    const onKey = modalBackdropKeyDown(onClose);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return dialogRef;
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve));
const cellTile = (id: string) => document.querySelector<HTMLElement>(`[data-cell="${CSS.escape(id)}"]`);

/**
 * Runs a UI state change inside a view transition: screens cross-fade with blur, and a matrix tile
 * morphs into its modal (`morph.to`) or back (`morph.from`). Plain update when unsupported or reduced motion.
 */
export function transition(update: () => void, morph?: { from: string | null; to: string | null }): void {
  if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    update();
    return;
  }
  const opening = morph?.to ? cellTile(morph.to) : null;
  const closing = morph?.from ? cellTile(morph.from) : null;
  if (opening) opening.style.viewTransitionName = "cell";
  const vt = document.startViewTransition(async () => {
    if (opening) opening.style.viewTransitionName = "";
    update();
    await nextTask();
    if (closing) closing.style.viewTransitionName = "cell";
  });
  void vt.finished.finally(() => {
    if (closing) closing.style.viewTransitionName = "";
  });
}
