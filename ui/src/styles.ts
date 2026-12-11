import { useEffect, useRef } from "preact/hooks";
import type { Grade } from "../../src/core/schemas";

const GRADE_STYLE: Record<Grade, string> = {
  A: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  B: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  C: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  D: "bg-orange-500/15 text-orange-700 dark:text-orange-300",
  E: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
};

export function gradeBadgeClass(grade: Grade | null): string {
  return grade ? GRADE_STYLE[grade] : "bg-stone-500/10 text-stone-500 dark:text-stone-400";
}

export function clauseDotClass(status: "pass" | "fail" | "pending" | boolean | null): string {
  if (status === "pass" || status === true) return "bg-emerald-500";
  if (status === "fail" || status === false) return "bg-rose-500";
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
