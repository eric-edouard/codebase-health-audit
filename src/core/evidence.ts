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
    const rows = g.rows.filter((r) => valid(r) && (!r.clause || c.checks?.some((ch) => ch.id === r.clause)));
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
export function combineEvidence(
  c: Criterion,
  parts: (Grade | undefined)[],
  assignments?: Criterion[],
): Grade | undefined {
  const present = parts.filter((p): p is Grade => !!p);
  const first = present[0];
  if (!first) return;
  const checks: Grade["checks"] = Object.create(null);
  for (const ch of c.checks ?? []) {
    const values = parts.flatMap((p, i) =>
      !assignments || assignments[i]?.checks?.some((x) => x.id === ch.id) ? [p?.checks[ch.id] ?? null] : [],
    );
    const decisive = checkMode(ch) === "any";
    if (checkMode(ch) === "global") {
      if (values.length !== 1) throw new Error("Global checks require one complete assignment");
      checks[ch.id] = values[0] ?? null;
      continue;
    }
    checks[ch.id] = values.includes(decisive) ? decisive : values.includes(null) ? null : !decisive;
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
  slot: "a" | "b" | "missing";
  why: string;
  quotes: (Quote & { verdict?: string; testFile?: boolean })[];

  positive: boolean;
  mode: CheckMode;
  observations?: { chunk: string; a: boolean | null; b: boolean | null }[];
  complete?: boolean;
}

// Dispatch and settlement must agree about what a packet can establish.
export function permitsRuling(claim: DisputedClaim, failure: boolean) {
  if (claim.slot !== "missing") return failure ? claim.mode === "all" || !!claim.complete : claim.positive;
  return !!claim.complete || (failure ? claim.mode === "all" : claim.mode === "any");
}

export function verifyRuling(claim: DisputedClaim, decision: string | undefined, quote?: Quote) {
  if (decision !== "failure" && decision !== "compliance") return;
  const failure = decision === "failure";
  if (
    !permitsRuling(claim, failure) ||
    !quote ||
    !claim.quotes.some((q) => q.file === quote.file && findQuoteLine(q.text, quote.text))
  )
    return;
  return claim.slot === "missing" ? { failure, quote: { file: quote.file, text: quote.text } } : failure;
}
