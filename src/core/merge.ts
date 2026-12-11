import { allFailingClauses, criterionHash, gradeIndex, isPassing, ladder } from "./ladder";
import { extractQuotesByClause } from "./quotes";
import type { Criterion, Grade, Quote, RawScore } from "./schemas";

interface SlotResult {
  grade: Grade | null;
  answers: Record<string, boolean | null>;
  quotesByClause: Record<string, Quote[]>;
  why: string;
  fix: string;
}

export interface MergedCriterion {
  id: string;
  area: string;
  angle: Criterion["angle"];
  question: string;
  hash: string;
  counted: boolean;
  grade: Grade | null;
  previous: Grade | null;
  trend: "new" | "same" | "better" | "worse" | "carried";
  disputed: boolean;
  single: boolean;
  checks: Record<string, boolean | null>;
  failingClauses: { id: string; tier: "D" | "C" | "B" | "A"; ask: string }[];
  quotesByClause: Record<string, Quote[]>;
  defects: {
    criterion: string;
    harm: string;
    file: string;
    text: string;
    slot: "a" | "b";
    confirmed: boolean;
  }[];
  a: SlotResult | null;
  b: SlotResult | null;
}

interface MergeCriterionInput {
  criterion: Criterion;
  staticAnswers: Record<string, boolean | null>;
  rawA: RawScore["grades"][number] | null;
  rawB: RawScore["grades"][number] | null;
  rulings: Record<string, boolean>;
  previousGrade: Grade | null;
  defects?: MergedCriterion["defects"];
}

function buildSlot(
  criterion: Criterion,
  raw: RawScore["grades"][number] | null,
  staticAnswers: Record<string, boolean | null>,
): SlotResult | null {
  if (!raw || !criterion.checks) return null;
  const quotesByClause = extractQuotesByClause(raw.rows);
  const answers: Record<string, boolean | null> = {};
  for (const check of criterion.checks) {
    if (check.id in staticAnswers) {
      answers[check.id] = staticAnswers[check.id] ?? null;
      continue;
    }
    const ans = raw.checks[check.id] ?? null;
    answers[check.id] = ans === false && (quotesByClause[check.id]?.length ?? 0) === 0 ? null : ans;
  }
  return {
    grade: ladder(criterion.checks, answers),
    answers,
    quotesByClause,
    why: raw.why,
    fix: raw.fix,
  };
}

function computeTrend(prev: Grade | null, next: Grade | null): MergedCriterion["trend"] {
  if (!prev || !next) return "new";
  if (prev === next) return "same";
  return gradeIndex(next) < gradeIndex(prev) ? "better" : "worse";
}

function settlePair(
  aVal: boolean | null,
  bVal: boolean | null,
): { merged: boolean | null; proven: boolean | null } {
  if (aVal === false && bVal === false) return { merged: false, proven: false };
  if (aVal === true && bVal === true) return { merged: true, proven: true };
  if (aVal === true || bVal === true) return { merged: true, proven: null };
  return { merged: null, proven: null };
}

function settleClause(
  criterionId: string,
  clauseId: string,
  staticAnswers: Record<string, boolean | null>,
  slotA: SlotResult | null,
  slotB: SlotResult | null,
  rulings: Record<string, boolean>,
  unruled: string[],
): { merged: boolean | null; proven: boolean | null } {
  if (clauseId in staticAnswers) {
    const val = staticAnswers[clauseId] ?? null;
    return { merged: val, proven: val };
  }
  const aVal = slotA?.answers[clauseId] ?? null;
  const bVal = slotB?.answers[clauseId] ?? null;
  if ((aVal === false) !== (bVal === false)) {
    const key = `${criterionId}|${clauseId}|${aVal === false ? "a" : "b"}`;
    if (!(key in rulings)) {
      unruled.push(key);
      return { merged: null, proven: null };
    }
    const passed = !rulings[key];
    return { merged: passed, proven: passed };
  }
  return settlePair(aVal, bVal);
}

function dedupeQuotes(quotes: readonly Quote[]): Quote[] {
  const seen = new Map<string, Quote>();
  for (const q of quotes) {
    const key = `${q.file}\0${q.text.trim()}`;
    const existing = seen.get(key);
    if (!existing || (existing.line === undefined && q.line !== undefined)) {
      seen.set(key, q);
    }
  }
  return [...seen.values()];
}

export function mergeCriterion(input: MergeCriterionInput): { record: MergedCriterion; unruled: string[] } {
  const { criterion, staticAnswers, rawA, rawB, rulings, previousGrade } = input;
  const checks = criterion.checks ?? [];
  const slotA = buildSlot(criterion, rawA, staticAnswers);
  const slotB = buildSlot(criterion, rawB, staticAnswers);
  const merged: Record<string, boolean | null> = {};
  const proven: Record<string, boolean | null> = {};
  const quotesByClause: Record<string, Quote[]> = {};
  const unruled: string[] = [];

  for (const check of checks) {
    const settled = settleClause(criterion.id, check.id, staticAnswers, slotA, slotB, rulings, unruled);
    merged[check.id] = settled.merged;
    proven[check.id] = settled.proven;
    const combined = dedupeQuotes([
      ...(slotA?.quotesByClause[check.id] ?? []),
      ...(slotB?.quotesByClause[check.id] ?? []),
    ]);
    if (combined.length > 0) quotesByClause[check.id] = combined;
  }

  let grade = ladder(checks, merged);
  let single = grade !== null && ladder(checks, proven) !== grade;
  if (single && isPassing(grade)) {
    grade = null;
    single = false;
  }

  const disputed =
    slotA?.grade != null &&
    slotB?.grade != null &&
    Math.abs(gradeIndex(slotA.grade) - gradeIndex(slotB.grade)) >= 2;

  return {
    unruled,
    record: {
      id: criterion.id,
      area: criterion.area,
      angle: criterion.angle,
      question: criterion.question,
      hash: criterionHash(criterion),
      counted: criterion.angle !== "simplicity",
      grade,
      previous: previousGrade,
      trend: computeTrend(previousGrade, grade),
      disputed,
      single,
      checks: merged,
      failingClauses: allFailingClauses(checks, merged).map((c) => ({ id: c.id, tier: c.grade, ask: c.ask })),
      quotesByClause,
      defects: input.defects ?? [],
      a: slotA,
      b: slotB,
    },
  };
}
