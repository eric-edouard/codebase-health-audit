import type { Quote, RawScore } from "./schemas";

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

/**
 * Extract ALL problem quotes per clause (fixes v1's single-quote overwrite bug where 11 of 12
 * violating files were silently dropped). Deduplicates identical (file, text) pairs.
 */
export function extractQuotesByClause(rows: RawScore["grades"][number]["rows"]): Record<string, Quote[]> {
  const out: Record<string, Quote[]> = {};
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.verdict !== "problem" || !row.clause || !row.text) continue;
    const key = `${row.clause}|${row.file}|${normalizeWs(row.text)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const list = out[row.clause] ?? [];
    list.push({ file: row.file, text: row.text });
    out[row.clause] = list;
  }
  for (const list of Object.values(out)) {
    list.sort((a, b) => a.file.localeCompare(b.file) || a.text.localeCompare(b.text));
  }
  return out;
}
