import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type DisputedClaim, permitsRuling } from "../core/evidence";
import { findQuoteLine, testFile } from "../core/quotes";
import type { Quote } from "../core/schemas";
import type { AreaChunkTask } from "./scoring";

function rankSource(file: string, text: string, terms: string[], claim: DisputedClaim) {
  const witnesses = claim.quotes.flatMap((q) => {
    if (q.file !== file) return [];
    const line = findQuoteLine(text, q.text);
    if (!line) return [];
    const offset = text.indexOf(q.text);
    return [{ text: q.text, offset: offset >= 0 ? offset : text.split("\n", line - 1).join("\n").length }];
  });
  const lower = text.toLowerCase();
  const hits = terms.filter((t) => lower.includes(t));
  const offset = Math.max(0, lower.indexOf(hits.sort((a, b) => b.length - a.length)[0] ?? ""));
  const rank = hits.length + terms.filter((t) => file.toLowerCase().includes(t)).length;
  return { file, text, rank, offset, witnesses };
}
function evidenceWindow(candidates: ReturnType<typeof rankSource>[], budget: number) {
  // An excerpt can prove a witness, never that we examined every file.

  const complete = candidates.reduce((n, c) => n + c.text.length + c.file.length + 32, 0) <= budget;
  const quotes: (Quote & { testFile: boolean })[] = [];
  const ranked = candidates.sort((a, b) => b.rank - a.rank || a.file.localeCompare(b.file));
  let remaining = budget;
  function add(file: string, text: string) {
    const cost = text.length + file.length + 32;
    if (cost > remaining || (!complete && !text)) return;
    quotes.push({ file, testFile: testFile.test(file), text });
    remaining -= cost;
  }
  if (complete) {
    for (const { file, text } of ranked) add(file, text);
    return { quotes, complete };
  }
  // Reserve space for both scorers, including distant citations in the same file.
  const count = ranked.reduce((n, c) => n + c.witnesses.length, 0);
  const width = Math.min(3000, Math.floor(budget / Math.max(1, count)));
  for (const { file, text, witnesses } of ranked) {
    for (const witness of witnesses) {
      if (quotes.some((q) => q.file === file && findQuoteLine(q.text, witness.text))) continue;
      const size = Math.max(width - file.length - 32, witness.text.length);
      const start = Math.max(0, witness.offset - Math.min(450, Math.floor((size - witness.text.length) / 2)));
      const excerpt = text.slice(start, start + size);
      if (findQuoteLine(excerpt, witness.text)) add(file, excerpt);
    }
  }
  for (const { file, text, offset } of ranked) {
    if (quotes.length >= 8) break;
    if (quotes.some((q) => q.file === file)) continue;
    const start = Math.max(0, offset - 450);
    add(file, text.slice(start, start + Math.min(3000, Math.max(0, remaining - file.length - 32))));
  }
  return { quotes, complete };
}
// Skip only chunks both scorers already established in the non-decisive direction.
function needsReview(claim: DisputedClaim, t: AreaChunkTask) {
  if (!t.criteria.some((c) => c.id === claim.criterionId && c.checks?.some((ch) => ch.id === claim.clauseId)))
    return false;
  if (claim.slot !== "missing") return true;
  const seen = claim.observations?.find((o) => o.chunk === t.chunkId);
  const settled = claim.mode === "all";
  return seen?.a !== settled || seen.b !== settled;
}

export async function resolveQuoteLines(
  claims: readonly DisputedClaim[],
  srcDir: string,
  tasks: readonly AreaChunkTask[],
  completeBudget = 24000,
): Promise<DisputedClaim[]> {
  const cache = new Map<string, string>();
  const out: DisputedClaim[] = [];
  for (const claim of claims) {
    const chunks = tasks.filter((t) => needsReview(claim, t));
    const files = [...new Set(chunks.flatMap((t) => t.files))];
    if (!files.length) continue;
    const terms = [...new Set(`${claim.clauseId} ${claim.ask}`.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [])];
    const candidates: ReturnType<typeof rankSource>[] = [];
    for (const file of files) {
      let text = cache.get(file);
      if (text === undefined) {
        text = await readFile(join(srcDir, file), "utf8");
        cache.set(file, text);
      }
      candidates.push(rankSource(file, text, terms, claim));
    }
    // A shared packet must fit after JSON escaping. Never upgrade a partial excerpt.
    const full = candidates.map(({ file, text }) => ({ file, text, testFile: testFile.test(file) }));
    const { quotes, complete } =
      chunks.length === 1 && JSON.stringify(full).length <= completeBudget
        ? { quotes: full, complete: true }
        : evidenceWindow(candidates, 24000);
    // Keep proposed citations alongside the source, without allowing an out-of-scope hint to become proof.
    const proposed = claim.key.endsWith("|support")
      ? claim.quotes
          .filter((q) => quotes.some((src) => src.file === q.file && findQuoteLine(src.text, q.text)))
          .slice(0, 2)
          .map((q) => ({ file: q.file, text: q.text.slice(0, 300) }))
      : [];
    const why = proposed.length
      ? `${claim.why.slice(0, 1000)}\nCheck these proposed citations against their context. If one proves the claim, quote it verbatim. Otherwise supply better evidence or abstain.\n${JSON.stringify(proposed)}`
      : claim.why.slice(0, 1800);
    out.push({ ...claim, why, quotes, complete });
  }
  return out;
}

// Accusations go to the other slot. Missing evidence has no accuser. Fill open batch
// capacity before opening another batch, preferring the less loaded provider on ties.
export function checkerPlan(claims: DisputedClaim[]) {
  const queues: { a: DisputedClaim[]; b: DisputedClaim[] } = { a: [], b: [] };
  const skipped: string[] = [],
    missing: DisputedClaim[] = [];
  for (const c of claims) {
    if (!c.quotes.some((q) => q.text.trim()) || !(permitsRuling(c, true) || permitsRuling(c, false)))
      skipped.push(c.key);
    else if (c.slot === "missing") missing.push(c);
    else queues[c.slot].push(c);
  }
  for (const c of missing) {
    const a = queues.a.length,
      b = queues.b.length;
    const fillA = (a % 15 === 0) === (b % 15 === 0) ? a <= b : a % 15 !== 0;
    queues[fillA ? "a" : "b"].push(c);
  }
  return { queues, skipped };
}

// Only claims with exactly the same complete scope can share a source packet.
export function checkerBatches(claims: DisputedClaim[]) {
  const groups = new Map<string, DisputedClaim[][]>();
  for (const c of claims) {
    const key = c.complete ? JSON.stringify(c.quotes.map((q) => q.file)) : "excerpt";
    const group = groups.get(key) ?? [];
    groups.set(key, group);
    const last = group.at(-1);
    if (!last || last.length === 15) group.push([c]);
    else last.push(c);
  }
  return [...groups.values()].flat();
}

export function checkerPayload(batch: DisputedClaim[]) {
  const first = batch[0];
  if (!first?.complete) return JSON.stringify(batch);
  return JSON.stringify({
    sharedSourcesForEveryClaim: first.quotes,
    claims: batch.map(({ quotes: _quotes, ...claim }) => claim),
  });
}
