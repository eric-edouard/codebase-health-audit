import { createHash } from "node:crypto";
import { certified, GRADES, type Grade, type Observation } from "./grades";
import { type ClauseCheck, type Criterion, TIERS } from "./schemas";

export function gradeIndex(grade: Grade): number {
  return GRADES.indexOf(grade);
}

/** True when a grade meets the passing bar (A or B). */
export function isPassing(grade: Grade | null): boolean {
  return grade === "A" || grade === "B";
}

/** Walk D -> C -> B -> A: first false stops one letter below its tier; null before false -> null. */
export function ladder(
  checks: readonly ClauseCheck[],
  answers: Record<string, boolean | null | undefined>,
): Grade | null {
  for (const tier of TIERS) {
    const vals = checks.filter((c) => c.grade === tier).map((c) => answers[c.id] ?? null);
    if (vals.includes(false)) {
      const below = GRADES[gradeIndex(tier) + 1];
      return below ?? "E";
    }
    if (vals.includes(null)) {
      return null;
    }
  }
  return "A";
}

/** Return the worst grade, or null if empty or any input is unassessed (null). */
export function worstGrade(grades: readonly (Grade | null)[]): Grade | null {
  if (grades.length === 0 || grades.some((g) => g === null)) {
    return null;
  }
  let worst: Grade = "A";
  for (const g of grades) {
    if (g !== null && gradeIndex(g) > gradeIndex(worst)) {
      worst = g;
    }
  }
  return worst;
}

interface AreaPassRatio {
  worst: Grade | null;
  passing: number;
  counted: number;
}

export function areaPassRatio(criteria: readonly (Observation & { counted: boolean })[]): AreaPassRatio {
  const counted = criteria.filter((c) => c.counted);
  const passing = counted.filter((c) => certified(c)).length;
  return {
    worst: worstGrade(counted.map((c) => c.grade)),
    passing,
    counted: counted.length,
  };
}

export function passSummary(criteria: readonly (Observation & { counted: boolean; trend?: string })[]): {
  passing: number;
  counted: number;
  pct: number;
  freshCount: number;
} {
  const ratio = areaPassRatio(criteria);
  const pct = ratio.counted > 0 ? Math.round((ratio.passing / ratio.counted) * 100) : 0;
  const freshCount = criteria.filter((c) => c.trend !== "carried").length;
  return { passing: ratio.passing, counted: ratio.counted, pct, freshCount };
}

function sortChecksCanonically(checks: readonly ClauseCheck[]): ClauseCheck[] {
  return [...checks].sort(
    (a, b) => TIERS.indexOf(a.grade) - TIERS.indexOf(b.grade) || a.id.localeCompare(b.id),
  );
}

/** Stable hash of criterion text/clauses (probe context is accounted for in the input digest). */
export function criterionHash(criterion: Criterion): string {
  const orderedLabels = Object.fromEntries(
    GRADES.filter((g) => g in criterion.labels).map((g) => [g, criterion.labels[g]]),
  );
  const payload = {
    question: criterion.question,
    scope: criterion.scope,
    measured: criterion.measured,
    labels: orderedLabels,
    checks: criterion.checks
      ? sortChecksCanonically(criterion.checks).map((c) => ({
          id: c.id,
          grade: c.grade,
          ask: c.ask,
          mode: c.mode,
          measured: c.measured,
          staticRule: c.staticRule,
        }))
      : null,
  };
  return createHash("sha1").update(JSON.stringify(payload)).digest("hex").slice(0, 12);
}

/** Return every failing clause across all tiers (D..A), sorted canonically by tier then id. */
export function allFailingClauses(
  checks: readonly ClauseCheck[],
  answers: Record<string, boolean | null | undefined>,
): ClauseCheck[] {
  return sortChecksCanonically(checks.filter((c) => answers[c.id] === false));
}
