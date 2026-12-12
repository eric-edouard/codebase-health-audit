import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DisputedClaim } from "../core/evidence";
import { findQuoteLine, testFile } from "../core/quotes";
import type { Quote } from "../core/schemas";
import type { AreaChunkTask } from "./scoring";

function rankSource(file: string, text: string, terms: string[], claim: DisputedClaim) {
  const needle = claim.quotes.find((q) => q.file === file && findQuoteLine(text, q.text))?.text;
  const lower = text.toLowerCase();
  const hits = terms.filter((t) => lower.includes(t));
  const offset = needle
    ? Math.max(0, text.indexOf(needle))
    : Math.max(0, lower.indexOf(hits.sort((a, b) => b.length - a.length)[0] ?? ""));
  const rank = (needle ? 100 : 0) + hits.length + terms.filter((t) => file.toLowerCase().includes(t)).length;
  return { file, text, rank, offset };
}
function evidenceWindow(candidates: ReturnType<typeof rankSource>[]) {
  // An excerpt can prove a witness, never that we examined every file.
  const complete = candidates.reduce((n, c) => n + c.text.length + c.file.length + 32, 0) <= 24000;
  const quotes: (Quote & { testFile: boolean })[] = [];
  for (const { file, text, offset } of candidates.sort(
    (a, b) => b.rank - a.rank || a.file.localeCompare(b.file),
  )) {
    const start = complete ? 0 : Math.max(0, offset - 450);
    quotes.push({
      file,
      testFile: testFile.test(file),
      text: complete ? text : text.slice(start, start + 3000),
    });
    if (!complete && quotes.length === 8) break;
  }
  return { quotes, complete };
}
// Skip only chunks both scorers already established in the non-decisive direction.
function needsReview(claim: DisputedClaim, t: AreaChunkTask) {
  if (!t.criteria.some((c) => c.id === claim.criterionId)) return false;
  if (!claim.missing || claim.mode === "global") return true;
  const seen = claim.observations?.find((o) => o.chunk === t.chunkId);
  const settled = claim.mode === "all";
  return seen?.a !== settled || seen.b !== settled;
}

export async function resolveQuoteLines(
  claims: readonly DisputedClaim[],
  srcDir: string,
  tasks: readonly AreaChunkTask[],
): Promise<DisputedClaim[]> {
  const cache = new Map<string, string>();
  const out: DisputedClaim[] = [];
  for (const claim of claims) {
    const chunks = tasks.filter((t) => needsReview(claim, t));
    const files = [...new Set(chunks.flatMap((t) => t.files))];
    if (!files.length) continue;
    const terms = [...new Set(`${claim.clauseId} ${claim.ask}`.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [])];
    const candidates: { file: string; text: string; rank: number; offset: number }[] = [];
    for (const file of files) {
      let text = cache.get(file);
      if (text === undefined) {
        text = await readFile(join(srcDir, file), "utf8");
        cache.set(file, text);
      }
      candidates.push(rankSource(file, text, terms, claim));
    }
    const { quotes, complete } = evidenceWindow(candidates);
    out.push({ ...claim, why: claim.why.slice(0, 1800), quotes, complete });
  }
  return out;
}
