import { type Grade, isPassing } from "./grades";
import { allFailingClauses, criterionHash, gradeIndex, ladder } from "./ladder";
import { dedupeQuotes, extractQuotesByClause } from "./quotes";
import type { Criterion, Quote, RawScore } from "./schemas";
import type { MeasuredResult, MergedCriterion, SlotResult } from "./scoreboard-schema";

export interface MeasuredOutcome {
  grade: Grade;
  measured: MeasuredResult;
}

export type Rulings = Record<string, boolean | { failure: boolean; quote: Quote; reason?: string }>;
interface MergeCriterionInput {
  criterion: Criterion;
  staticAnswers: Record<string, boolean | null>;
  measuredOutcome?: MeasuredOutcome | null;
  rawA: RawScore["grades"][number] | null;
  rawB: RawScore["grades"][number] | null;
  rulings: Rulings;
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
    answers[check.id] = raw.checks[check.id] ?? null;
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

// A positive observation with an abstention needs corroboration from the abstaining slot.
function supportKey(id: string, ch: string, a: boolean | null, b: boolean | null) {
  if (a === true && b === null) return `${id}|${ch}|a|support`;
  if (b === true && a === null) return `${id}|${ch}|b|support`;
}
export function supportRequests(rows: readonly MergedCriterion[]) {
  return rows.flatMap(({ a, b, id, threshold, single }) => {
    if (!a || !b || !(single || threshold === "single")) return [];
    return Object.keys(a.answers).flatMap(
      (ch) => supportKey(id, ch, a.answers[ch] ?? null, b.answers[ch] ?? null) ?? [],
    );
  });
}

// Archived disputes stored only a boolean. New ones retain the verified source in settlement.
function disputeFailure(decision: Rulings[string] | undefined) {
  return typeof decision === "boolean" ? decision : decision?.failure;
}

function settleClause(
  criterionId: string,
  clauseId: string,
  staticAnswers: Record<string, boolean | null>,
  slotA: SlotResult | null,
  slotB: SlotResult | null,
  rulings: Rulings,
  unruled: string[],
): { merged: boolean | null; proven: boolean | null } {
  if (clauseId in staticAnswers) {
    const val = staticAnswers[clauseId] ?? null;
    return { merged: val, proven: val };
  }
  const aVal = slotA?.answers[clauseId] ?? null;
  const bVal = slotB?.answers[clauseId] ?? null;
  if (aVal === null && bVal === null) {
    const key = `${criterionId}|${clauseId}|missing`;
    const decision = rulings[key];
    if (typeof decision === "object") return { merged: !decision.failure, proven: null };
    unruled.push(key);
    return { merged: null, proven: null };
  }
  if ((aVal === false) !== (bVal === false)) {
    const key = `${criterionId}|${clauseId}|${aVal === false ? "a" : "b"}`;
    const decision = disputeFailure(rulings[key]);
    if (decision === undefined) {
      unruled.push(key);
      return { merged: null, proven: null };
    }
    if (decision) return { merged: false, proven: false };
    // A rebuttal cannot establish compliance without a positive observation.
    if (aVal !== true && bVal !== true) {
      unruled.push(key);
      return { merged: null, proven: null };
    }
    return { merged: true, proven: true };
  }
  const key = supportKey(criterionId, clauseId, aVal, bVal);
  return settleSupport(key, aVal, rulings, unruled);
}
function settleSupport(key: string | undefined, aVal: boolean | null, rulings: Rulings, unruled: string[]) {
  if (!key) return { merged: aVal, proven: aVal };
  const proof = rulings[key];
  if (typeof proof !== "object") return { merged: true, proven: null };
  if (!proof.failure) return { merged: true, proven: true };
  unruled.push(key);
  return { merged: null, proven: null };
}

function support(
  input: MergeCriterionInput,
  grade: Grade | null,
  merged: SlotResult["answers"],
  proven: SlotResult["answers"],
): Pick<MergedCriterion, "threshold" | "gaps"> {
  const checks = input.criterion.checks ?? [];
  if (!checks.length)
    return grade
      ? { threshold: isPassing(grade) ? "met" : "below" }
      : { threshold: "uncertain", gaps: { measurement: "Measurement unavailable" } };
  const gaps = gapReasons(input, merged);
  const ids = checks.filter((ch) => ch.grade !== "A").map((ch) => ch.id);
  const threshold = ids.some((id) => proven[id] === false)
    ? "below"
    : ids.every((id) => proven[id] === true)
      ? "met"
      : ids.every((id) => merged[id] != null)
        ? "single"
        : "uncertain";
  return { threshold, gaps };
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
      ...["a", "b", "missing", "a|support", "b|support"].flatMap((slot) => {
        const ruling = rulings[`${criterion.id}|${check.id}|${slot}`];
        return typeof ruling === "object" &&
          (ruling.failure || slot === "missing" || slot.endsWith("|support"))
          ? [ruling.quote]
          : [];
      }),
    ]);
    if (combined.length > 0) quotesByClause[check.id] = combined;
  }

  const grade = checks.length > 0 ? ladder(checks, merged) : (input.measuredOutcome?.grade ?? null);
  const single = checks.length > 0 && grade !== null && ladder(checks, proven) !== grade;

  const disputed =
    slotA?.grade != null &&
    slotB?.grade != null &&
    Math.abs(gradeIndex(slotA.grade) - gradeIndex(slotB.grade)) >= 2;

  return {
    unruled: [...unruled].sort(),
    record: {
      id: criterion.id,
      area: criterion.area,
      angle: criterion.angle,
      question: criterion.question,
      hash: criterionHash(criterion),
      counted: true,
      grade,
      previous: previousGrade,
      trend: computeTrend(previousGrade, grade),
      disputed,
      single,
      ...support(input, grade, merged, proven),
      checks: merged,
      ...(input.measuredOutcome ? { measured: input.measuredOutcome.measured } : {}),
      failingClauses: allFailingClauses(checks, merged).map((c) => ({ id: c.id, tier: c.grade, ask: c.ask })),
      quotesByClause,
      defects: input.defects ?? [],
      a: slotA,
      b: slotB,
    },
  };
}

function gapReasons(input: MergeCriterionInput, merged: SlotResult["answers"]) {
  const gaps: Record<string, string> = {};
  for (const ch of input.criterion.checks ?? []) {
    if (merged[ch.id] !== null) continue;
    if (ch.staticRule) gaps[ch.id] = "Static tool unavailable";
    else if (ch.measured) gaps[ch.id] = "Measurement unavailable";
    else if (ch.inventory) gaps[ch.id] = "Missing file inventory";
    else if (ch.id in input.staticAnswers)
      gaps[ch.id] =
        ch.sources || input.criterion.reviewSources
          ? "Required sources missing or over budget"
          : "Complete scope exceeds prompt budget";
    else gaps[ch.id] = unresolved(input, ch.id);
  }
  return gaps;
}

function unresolved(input: MergeCriterionInput, id: string) {
  return input.rawA?.checks[id] != null && input.rawB?.checks[id] != null
    ? "Scorers disagree"
    : "Insufficient evidence";
}
