import { createHash } from "node:crypto";
import { type ClauseCheck, type Criterion, GRADES, type Grade, TIERS } from "./schemas";

export function gradeIndex(grade: Grade): number {
  return GRADES.indexOf(grade);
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

// fallow-ignore-next-line unused-export
export function measuredGrade(criterion: Criterion, count: number | null): Grade | null {
  if (count === null || !criterion.measured) return null;
  for (const g of GRADES) {
    const cap = criterion.measured.max[g];
    if (cap !== undefined && count <= cap) return g;
  }
  return "E";
}

interface AreaPassRatio {
  worst: Grade | null;
  passing: number;
  counted: number;
}

export function areaPassRatio(criteria: readonly { grade: Grade | null; counted: boolean }[]): AreaPassRatio {
  const counted = criteria.filter((c) => c.counted);
  const passing = counted.filter((c) => c.grade === "A" || c.grade === "B").length;
  return {
    worst: worstGrade(counted.map((c) => c.grade)),
    passing,
    counted: counted.length,
  };
}

/** Stable hash of criterion text/clauses (excludes probe/measured metadata so probe tweaks keep trends). */
export function criterionHash(criterion: Criterion): string {
  const payload = {
    question: criterion.question,
    labels: criterion.labels,
    checks: criterion.checks?.map((c) => ({ id: c.id, grade: c.grade, ask: c.ask })) ?? null,
    measured: criterion.measured ?? null,
  };
  return createHash("sha1").update(JSON.stringify(payload)).digest("hex").slice(0, 12);
}

/** Return every failing clause across all tiers (D..A), not just the lowest failing tier. */
export function allFailingClauses(
  checks: readonly ClauseCheck[],
  answers: Record<string, boolean | null | undefined>,
): ClauseCheck[] {
  return checks.filter((c) => answers[c.id] === false);
}
