/** Shared grade scale (zero runtime dependencies so browser bundles never pull in zod). */
export const GRADES = ["A", "B", "C", "D", "E"] as const;
export type Grade = (typeof GRADES)[number];

/** True when a grade meets the passing bar (A or B). */
export function isPassing(grade: Grade | null): boolean {
  return grade === "A" || grade === "B";
}

export interface Observation {
  grade: Grade | null;
  single?: boolean;
  stale?: boolean;
  threshold?: "met" | "below" | "single" | "uncertain";
}
export function thresholdOf(c: Observation) {
  if (c.stale) return "uncertain";
  if (c.threshold) return c.threshold;
  if (!c.grade) return "uncertain";
  if (c.single) return "single";
  return isPassing(c.grade) ? "met" : "below";
}
export const certified = (c: Observation) => thresholdOf(c) === "met";

export function needsRecheck(c: Observation) {
  return c.grade !== "A" || !!c.single || !!c.stale;
}
