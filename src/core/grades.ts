/** Shared grade scale (zero runtime dependencies so browser bundles never pull in zod). */
export const GRADES = ["A", "B", "C", "D", "E"] as const;
export type Grade = (typeof GRADES)[number];
