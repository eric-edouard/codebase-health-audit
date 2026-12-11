import { gradeIndex, isPassing, worstGrade } from "./ladder";
import type { FixPacket, Grade, MergedCriterion, Quote } from "./schemas";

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

function absorbBatch(target: WorkingBatch, other: WorkingBatch): void {
  for (const oc of other.criteria) target.criteria.push(oc);
  for (const ofile of other.files) target.files.add(ofile);
  for (const ojoin of other.joins) target.joins.add(ojoin);
}

function indexJoins(
  area: string,
  joins: Iterable<string>,
  target: WorkingBatch,
  byAreaFile: Map<string, WorkingBatch>,
): void {
  if (area === "workspace") return;
  for (const f of joins) byAreaFile.set(`${area}\0${f}`, target);
}

function groupFailingCriteria(criteria: readonly MergedCriterion[], hubs: readonly string[]): WorkingBatch[] {
  const groups = new Set<WorkingBatch>();
  const byAreaFile = new Map<string, WorkingBatch>();

  for (const c of criteria) {
    if (!c.counted || c.grade === null || isPassing(c.grade)) continue;
    const files = problemFilesOf(c);
    const joins = new Set([...files].filter((f) => !matchesAnyGlob(f, hubs)));
    const overlapList = collectOverlapping(c.area, joins, byAreaFile).sort(
      (a, b) => b.criteria.length - a.criteria.length,
    );
    const target: WorkingBatch = overlapList[0] ?? {
      area: c.area,
      criteria: [],
      joins: new Set<string>(),
      files: new Set<string>(),
    };
    target.criteria.push(c);
    for (const f of files) target.files.add(f);
    for (const f of joins) target.joins.add(f);
    indexJoins(c.area, joins, target, byAreaFile);
    for (const other of overlapList.slice(1)) {
      absorbBatch(target, other);
      indexJoins(c.area, other.joins, target, byAreaFile);
      groups.delete(other);
    }
    groups.add(target);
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
  const packets = groupFailingCriteria(criteria, hubs).map((g): FixPacket => {
    const sortedCriteria = [...g.criteria].sort((a, b) => a.id.localeCompare(b.id));
    const worst = (worstGrade(sortedCriteria.map((c) => c.grade)) ?? "E") as Grade;
    const files = [...g.files].sort();
    const callers = [...new Set(files.flatMap((f) => callersByFile[f] ?? []))]
      .filter((c) => !g.files.has(c))
      .sort();
    const verificationCommands = [
      ...new Set(sortedCriteria.flatMap((c) => verificationByCriterion[c.id] ?? [])),
    ].sort();
    const failingClauses = sortedCriteria.flatMap((c) =>
      c.failingClauses.map((fc) => ({ criterion: c.id, clause: fc.id, tier: fc.tier, ask: fc.ask })),
    );
    const quotes: (Quote & { criterion: string; clause: string })[] = sortedCriteria
      .flatMap((c) =>
        Object.entries(c.quotesByClause)
          .sort(([a], [b]) => a.localeCompare(b))
          .flatMap(([clause, list]) => list.map((q) => ({ ...q, criterion: c.id, clause }))),
      )
      .sort(
        (a, b) =>
          a.file.localeCompare(b.file) || a.clause.localeCompare(b.clause) || a.text.localeCompare(b.text),
      );
    return {
      id: "",
      area: g.area,
      worst,
      criteria: sortedCriteria.map((c) => c.id),
      failingClauses,
      quotes,
      files,
      callers,
      verificationCommands,
      projectedLift: sortedCriteria.length,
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
