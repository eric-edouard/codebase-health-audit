/** Shared grade scale (zero runtime dependencies so browser bundles never pull in zod). */
export const GRADES = ["A", "B", "C", "D", "E"] as const;
export type Grade = (typeof GRADES)[number];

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
  return c.grade === "A" || c.grade === "B" ? "met" : "below";
}
export const certified = (c: Observation) => thresholdOf(c) === "met";
