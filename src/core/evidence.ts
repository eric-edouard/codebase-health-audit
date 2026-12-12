import { findQuoteLine } from "./quotes";
import { type CheckMode, type Criterion, checkMode, type Quote, type RawScore } from "./schemas";

type Grade = RawScore["grades"][number];

// Models cannot expand their assigned scope by naming another file in a quote.
export function validateEvidence(
  score: RawScore,
  criteria: readonly Criterion[],
  sources: ReadonlyMap<string, string>,
) {
  const valid = (q: { file: string; text?: string }) =>
    Boolean(q.text && findQuoteLine(sources.get(q.file) ?? "", q.text));
  const grades: Grade[] = [];
  for (const c of criteria) {
    const matches = score.grades.filter((g) => g.id === c.id);
    const g = matches[0];
    if (!g || matches.length !== 1) continue;
    const rows = g.rows.filter(valid);
    const checks: Grade["checks"] = Object.create(null);
    for (const ch of c.checks ?? []) {
      const v = g.checks[ch.id] ?? null;
      const needsWitness = v === false || checkMode(ch) === "any" || checkMode(ch) === "global";
      checks[ch.id] =
        !needsWitness || rows.some((r) => r.clause === ch.id && r.verdict === (v ? "fine" : "problem"))
          ? v
          : null;
    }
    grades.push({ ...g, rows, checks });
  }
  return {
    ...score,
    grades,
    defects: score.defects.filter((d) => valid(d) && criteria.some((c) => c.id === d.criterion)),
  };
}

// Missing chunks count as unknown. One counterexample disproves all, one witness proves any.
export function combineEvidence(c: Criterion, parts: (Grade | undefined)[]): Grade | undefined {
  const present = parts.filter((p): p is Grade => !!p);
  const first = present[0];
  if (!first) return;
  const checks: Grade["checks"] = Object.create(null);
  for (const ch of c.checks ?? []) {
    const values = parts.map((p) => p?.checks[ch.id] ?? null);
    const decisive = checkMode(ch) === "any";
    checks[ch.id] =
      checkMode(ch) === "global" && parts.length > 1
        ? null
        : values.includes(decisive)
          ? decisive
          : values.includes(null)
            ? null
            : !decisive;
  }
  return {
    ...first,
    checks,
    rows: present.flatMap((g) => g.rows),
    why: [...new Set(present.map((g) => g.why))].join("\n").slice(0, 4000),
    fix: present.find((g) => g.fix)?.fix ?? "",
  };
}

export interface DisputedClaim {
  key: string;
  criterionId: string;
  clauseId: string;
  ask: string;
  slot: "a" | "b";
  why: string;
  quotes: (Quote & { verdict?: string; testFile?: boolean })[];
  missing: boolean;
  positive: boolean;
  mode: CheckMode;
  observations?: { chunk: string; a: boolean | null; b: boolean | null }[];
  complete?: boolean;
}

export function verifyRuling(claim: DisputedClaim, decision: string | undefined, quote?: Quote) {
  if (decision !== "failure" && decision !== "compliance") return;
  const failure = decision === "failure";

  if (!quote || !claim.quotes.some((q) => q.file === quote.file && findQuoteLine(q.text, quote.text))) return;
  const decisive = (claim.mode === "all" && failure) || (claim.mode === "any" && !failure);
  if (!claim.missing) {
    if (!failure && !claim.positive) return;
    if (failure && claim.mode !== "all" && !claim.complete) return;
    return failure;
  }
  if (claim.complete || decisive) return { failure, quote: { file: quote.file, text: quote.text } };
}
