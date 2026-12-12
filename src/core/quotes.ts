import type { Quote, RawScore } from "./schemas";

export const testFile = /(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;

function normalizeWs(text: string): string {
  return text.split(/\s+/).filter(Boolean).join(" ");
}

/** Find the 1-based line number where `snippet` starts in `fileContent` (whitespace-insensitive), or null. */
export function findQuoteLine(fileContent: string, snippet: string): number | null {
  const needle = normalizeWs(snippet);
  if (!needle) return null;

  const lines = fileContent.split(/\r?\n/);
  const starts: number[] = [];
  let pos = 0;
  for (const line of lines) {
    starts.push(pos);
    const norm = normalizeWs(line);
    if (norm.length > 0) {
      pos += norm.length + 1;
    }
  }

  const haystack = normalizeWs(fileContent);
  const idx = haystack.indexOf(needle);
  if (idx < 0) return null;

  let lo = 0;
  let hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((starts[mid] ?? 0) <= idx) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(1, lo);
}

/** Deduplicate quotes by (file, normalized text), preserving lowest defined line number and sorting canonically. */
export function dedupeQuotes(quotes: readonly Quote[]): Quote[] {
  const seen = new Map<string, Quote>();
  for (const q of quotes) {
    const key = `${q.file}\0${normalizeWs(q.text)}`;
    const existing = seen.get(key);
    if (!existing) {
      seen.set(key, q);
    } else {
      const qLine = q.line ?? Number.POSITIVE_INFINITY;
      const eLine = existing.line ?? Number.POSITIVE_INFINITY;
      if (qLine < eLine || (qLine === eLine && q.text.localeCompare(existing.text) < 0)) {
        seen.set(key, q);
      }
    }
  }
  return [...seen.values()].sort((a, b) => a.file.localeCompare(b.file) || a.text.localeCompare(b.text));
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Extract ALL problem quotes per clause (fixes v1's single-quote overwrite bug where 11 of 12
 * violating files were silently dropped). Deduplicates identical (file, text) pairs.
 */
export function extractQuotesByClause(rows: RawScore["grades"][number]["rows"]): Record<string, Quote[]> {
  const grouped = new Map<string, Quote[]>();
  for (const row of rows) {
    if (row.verdict !== "problem" || !row.clause || !row.text || FORBIDDEN_KEYS.has(row.clause)) continue;
    const list = grouped.get(row.clause) ?? [];
    list.push({ file: row.file, text: row.text });
    grouped.set(row.clause, list);
  }
  const out: Record<string, Quote[]> = Object.create(null);
  for (const [clause, list] of grouped) {
    out[clause] = dedupeQuotes(list);
  }
  return out;
}
