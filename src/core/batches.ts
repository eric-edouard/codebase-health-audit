import type { FixPacket, Grade } from "../shared/types";
import { gradeIndex, isPassing, worstGrade } from "./ladder";
import type { MergedCriterion } from "./merge";
import type { Quote } from "./schemas";

interface WorkingBatch {
  area: string;
  criteria: MergedCriterion[];
  joins: Set<string>;
  files: Set<string>;
}

const globCache = new Map<string, Bun.Glob>();

export function matchesAnyGlob(file: string, patterns: readonly string[]): boolean {
  for (const pat of patterns) {
    let glob = globCache.get(pat);
    if (!glob) {
      glob = new Bun.Glob(pat);
      globCache.set(pat, glob);
    }
    if (glob.match(file)) return true;
  }
  return false;
}

function problemFilesOf(criterion: MergedCriterion): Set<string> {
  const files = new Set<string>();
  for (const list of Object.values(criterion.quotesByClause)) {
    for (const q of list) files.add(q.file);
  }
  return files;
}

function collectOverlapping(
  area: string,
  joins: ReadonlySet<string>,
  byAreaFile: ReadonlyMap<string, WorkingBatch>,
): WorkingBatch[] {
  if (area === "workspace") return [];
  const found = new Set<WorkingBatch>();
  for (const f of joins) {
    const hit = byAreaFile.get(`${area}\0${f}`);
    if (hit) found.add(hit);
  }
  return [...found];
}

function groupFailingCriteria(criteria: readonly MergedCriterion[], hubs: readonly string[]): WorkingBatch[] {
  const groups = new Set<WorkingBatch>();
  const byAreaFile = new Map<string, WorkingBatch>();

  for (const c of criteria) {
    if (!c.counted || c.grade === null || isPassing(c.grade)) continue;
    const files = problemFilesOf(c);
    const joins = new Set([...files].filter((f) => !matchesAnyGlob(f, hubs)));
    const overlapList = collectOverlapping(c.area, joins, byAreaFile);
    const merged: WorkingBatch = {
      area: c.area,
      criteria: [c, ...overlapList.flatMap((g) => g.criteria)],
      joins: new Set([...joins, ...overlapList.flatMap((g) => [...g.joins])]),
      files: new Set([...files, ...overlapList.flatMap((g) => [...g.files])]),
    };
    for (const g of overlapList) groups.delete(g);
    groups.add(merged);
    if (c.area !== "workspace") {
      for (const f of merged.joins) byAreaFile.set(`${c.area}\0${f}`, merged);
    }
  }
  return [...groups];
}

/**
 * Group failing criteria (< B) within the same area by shared non-hub files (1 batch = 1 PR)
 * and generate self-contained Agent Fix Packets with all violating sites, failing clauses,
 * caller blast radius, and projected score lift.
 */
export function buildFixPackets(
  criteria: readonly MergedCriterion[],
  hubs: readonly string[],
  callersByFile: Record<string, string[]> = {},
  verificationByCriterion: Record<string, string[]> = {},
): FixPacket[] {
  const packets = groupFailingCriteria(criteria, hubs).map((g, idx): FixPacket => {
    const worst = (worstGrade(g.criteria.map((c) => c.grade)) ?? "E") as Grade;
    const files = [...g.files].sort();
    const callers = [...new Set(files.flatMap((f) => callersByFile[f] ?? []))]
      .filter((c) => !g.files.has(c))
      .sort();
    const verificationCommands = [
      ...new Set(g.criteria.flatMap((c) => verificationByCriterion[c.id] ?? [])),
    ].sort();
    const failingClauses = g.criteria.flatMap((c) =>
      c.failingClauses.map((fc) => ({ criterion: c.id, clause: fc.id, tier: fc.tier, ask: fc.ask })),
    );
    const quotes: (Quote & { criterion: string; clause: string })[] = g.criteria.flatMap((c) =>
      Object.entries(c.quotesByClause).flatMap(([clause, list]) =>
        list.map((q) => ({ ...q, criterion: c.id, clause })),
      ),
    );
    return {
      id: `batch-${String(idx + 1).padStart(2, "0")}`,
      area: g.area,
      worst,
      criteria: g.criteria.map((c) => c.id).sort(),
      failingClauses,
      quotes,
      files,
      callers,
      verificationCommands,
      projectedLift: g.criteria.length,
    };
  });

  return packets
    .sort(
      (a, b) =>
        gradeIndex(b.worst) - gradeIndex(a.worst) ||
        b.criteria.length - a.criteria.length ||
        (a.criteria[0] ?? "").localeCompare(b.criteria[0] ?? ""),
    )
    .map((p, idx) => ({ ...p, id: `batch-${String(idx + 1).padStart(2, "0")}` }));
}

/** Format a FixPacket as a copy-pasteable prompt for any coding agent. */
export function formatFixPacketMarkdown(packet: FixPacket): string {
  const lines = [
    `# Fix Packet ${packet.id} (${packet.area} · worst ${packet.worst} · +${packet.projectedLift} passing)`,
    "",
    "## Failing clauses to satisfy",
    ...packet.failingClauses.map((f) => `- [${f.tier}] \`${f.criterion}.${f.clause}\`: ${f.ask}`),
    "",
    "## Violating sites",
    ...packet.quotes.map(
      (q) => `- \`${q.file}${q.line ? `:${q.line}` : ""}\` (${q.criterion}.${q.clause}): \`${q.text}\``,
    ),
  ];
  if (packet.callers.length > 0) {
    lines.push("", "## Blast radius (callers)", ...packet.callers.map((c) => `- \`${c}\``));
  }
  if (packet.verificationCommands.length > 0) {
    lines.push("", "## Verification", ...packet.verificationCommands.map((cmd) => `- \`${cmd}\``));
  }
  return `${lines.join("\n")}\n`;
}
