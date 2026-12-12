import { useEffect, useRef } from "preact/hooks";
import type { Grade } from "../../src/core/grades";

// Consistent green -> amber -> orange -> red ramp; letters always shown, matching clause dots.
const GRADE_STYLE: Record<Grade, string> = {
  A: "bg-good-600 text-white dark:bg-good-500",
  B: "bg-good-100 text-good-800 dark:bg-good-500/20 dark:text-good-300",
  C: "bg-warn-100 text-warn-800 dark:bg-warn-500/20 dark:text-warn-200",
  D: "bg-orange-500 text-white dark:bg-orange-500",
  E: "bg-bad-600 text-white dark:bg-bad-600",
};

export function gradeBadgeClass(grade: Grade | null): string {
  return grade ? GRADE_STYLE[grade] : "bg-stone-200/70 text-stone-500 dark:bg-stone-800 dark:text-stone-400";
}

export function clauseDotClass(status: "pass" | "fail" | "pending" | boolean | null): string {
  if (status === "pass" || status === true) return "bg-good-600 dark:bg-good-500";
  if (status === "fail" || status === false) return "bg-bad-600 dark:bg-bad-500";
  return "bg-stone-300 dark:bg-stone-600";
}

export function clauseTextClass(
  status: "pass" | "fail" | "pending" | "running" | "disputed" | boolean | null,
): string {
  if (status === "pass" || status === true) return "text-good-600 dark:text-good-400";
  if (status === "fail" || status === false) return "text-bad-600 dark:text-bad-400";
  if (status === "disputed") return "text-warn-600 dark:text-warn-400";
  return "text-[var(--fg-muted)]";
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
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus();
    const onKey = modalBackdropKeyDown(onClose);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      previous?.focus();
    };
  }, [onClose]);
  return dialogRef;
}
