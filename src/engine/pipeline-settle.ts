import { buildFixPackets } from "../core/batches";
import type { CutCandidate } from "../core/broad-schema";
import type { DisputedClaim } from "../core/evidence";
import { certified } from "../core/grades";
import { areaPassRatio, criterionHash, ladder } from "../core/ladder";
import type { Rulings } from "../core/merge";
import { type MeasuredOutcome, mergeCriterion } from "../core/merge";
import { type ClauseCheck, type Criterion, checkMode, type HealthMap } from "../core/schemas";
import type { MergedCriterion, StoredScoreboard } from "../core/scoreboard-schema";
import { clauseStateOf } from "../shared/policy";
import type { EventLog } from "./events";
import type { ScoredSlotData } from "./scoring";
import { loadLatestScoreboardEntry } from "./store";

export function mergeAllCriteria(
  map: HealthMap | undefined,
  staticByCriterion: Record<string, Record<string, boolean | null>>,
  slotA: ScoredSlotData,
  slotB: ScoredSlotData,
  rulings: Rulings,
  measuredOutcomes: Record<string, MeasuredOutcome> = {},
  prevBoard?: StoredScoreboard | null,
): { merged: MergedCriterion[]; unruled: string[] } {
  const prevById = new Map((prevBoard?.criteria ?? []).map((c) => [c.id, c]));
  const merged: MergedCriterion[] = [];
  const allUnruled: string[] = [];
  for (const criterion of map?.criteria ?? []) {
    const prev = prevById.get(criterion.id);
    const res = mergeCriterion({
      criterion,
      staticAnswers: staticByCriterion[criterion.id] ?? {},
      measuredOutcome: measuredOutcomes[criterion.id] ?? null,
      rawA: slotA.byCriterion.get(criterion.id) ?? null,
      rawB: slotB.byCriterion.get(criterion.id) ?? null,
      rulings,
      previousGrade: prev && prev.hash === criterionHash(criterion) && !prev.stale ? prev.grade : null,
    });
    merged.push(res.record);
    allUnruled.push(...res.unruled);
  }
  return { merged, unruled: allUnruled };
}

function clauseStates<S>(checks: readonly ClauseCheck[], statusOf: (clauseId: string) => S) {
  return checks.map((ch) => ({ id: ch.id, tier: ch.grade, status: statusOf(ch.id) }));
}

export function emitStaticCellEvents(
  map: HealthMap | undefined,
  staticByCriterion: Record<string, Record<string, boolean | null>>,
  events: EventLog,
  measuredOutcomes: Record<string, MeasuredOutcome> = {},
): void {
  for (const c of map?.criteria ?? []) {
    const checks = c.checks ?? [];
    const outcome = measuredOutcomes[c.id];
    if (checks.length === 0 && outcome) {
      events.emit({
        type: "cell.state",
        at: new Date().toISOString(),
        area: c.area,
        angle: c.angle,
        criterionId: c.id,
        state: "settled",
        grade: outcome.grade,
      });
      continue;
    }
    const answers = staticByCriterion[c.id] ?? {};
    const clauses = clauseStates(checks, (id) => clauseStateOf(id in answers ? answers[id] : undefined));
    const anyFail = clauses.some((cl) => cl.status === "fail");
    const anyStatic = clauses.some((cl) => cl.status === "pass" || cl.status === "fail");
    const provisionalGrade = anyStatic ? ladder(checks, answers) : null;
    events.emit({
      type: "cell.state",
      at: new Date().toISOString(),
      area: c.area,
      angle: c.angle,
      criterionId: c.id,
      state: anyFail ? "static-fail" : anyStatic ? "static-pass" : "queued",
      provisionalGrade,
      clauses,
    });
  }
}

export function emitProvisionalCellEvents(
  criteria: readonly Criterion[],
  staticByCriterion: Record<string, Record<string, boolean | null>>,
  slotA: ScoredSlotData,
  slotB: ScoredSlotData,
  slot: "a" | "b",
  model: string,
  events: EventLog,
): void {
  const now = new Date().toISOString();
  for (const criterion of criteria) {
    if (!criterion.checks?.length) continue;
    const rawA = slotA.byCriterion.get(criterion.id) ?? null;
    const rawB = slotB.byCriterion.get(criterion.id) ?? null;
    if (!rawA && !rawB) continue;
    const { record, unruled } = mergeCriterion({
      criterion,
      staticAnswers: staticByCriterion[criterion.id] ?? {},
      rawA,
      rawB,
      rulings: {},
      previousGrade: null,
    });
    const unruledSet = new Set(unruled);
    const provisionalGrade = record.grade ?? record.a?.grade ?? record.b?.grade ?? null;
    const clauses = clauseStates(criterion.checks, (id) =>
      unruledSet.has(`${criterion.id}|${id}|a`) || unruledSet.has(`${criterion.id}|${id}|b`)
        ? ("disputed" as const)
        : clauseStateOf(record.checks[id] ?? record.a?.answers[id] ?? record.b?.answers[id]),
    );
    events.emit({
      type: "cell.state",
      at: now,
      area: criterion.area,
      angle: criterion.angle,
      criterionId: criterion.id,
      state: unruled.length > 0 ? "cross-checking" : slot === "a" ? "scorer-a" : "scorer-b",
      provisionalGrade,
      votes: { a: rawA?.checks, b: rawB?.checks },
      clauses,
      model,
    });
  }
}

export function emitSettledCellEvents(
  merged: readonly MergedCriterion[],
  map: HealthMap | undefined,
  events: EventLog,
): void {
  const byId = new Map((map?.criteria ?? []).map((c) => [c.id, c]));
  for (const c of merged) {
    const checks = byId.get(c.id)?.checks ?? [];
    const clauses = clauseStates(checks, (id) => clauseStateOf(c.checks[id]));
    events.emit({
      type: "cell.state",
      at: new Date().toISOString(),
      area: c.area,
      angle: c.angle,
      criterionId: c.id,
      state: "settled",
      grade: c.grade,
      clauses,
    });
  }
}

export function buildDisputedClaims(
  unruledKeys: readonly string[],
  merged: readonly MergedCriterion[],
  map: HealthMap | undefined,
  slots: ScoredSlotData[],
): DisputedClaim[] {
  const byId = new Map(merged.map((m) => [m.id, m]));
  const mapById = new Map((map?.criteria ?? []).map((c) => [c.id, c]));
  const claims: DisputedClaim[] = [];
  for (const key of unruledKeys) {
    const [criterionId, clauseId, slot] = key.split("|");
    if (!criterionId || !clauseId || (slot !== "a" && slot !== "b" && slot !== "missing")) continue;
    const record = byId.get(criterionId);
    const crit = mapById.get(criterionId);
    const ch = crit?.checks?.find((c) => c.id === clauseId);
    const ask = ch?.ask ?? clauseId;
    const grades = slots.flatMap((s) => s.byCriterion.get(criterionId) ?? []);
    const evidence = grades.flatMap((g) =>
      g.rows.flatMap((r) =>
        r.clause === clauseId && r.text ? [{ file: r.file, text: r.text, verdict: r.verdict }] : [],
      ),
    );

    claims.push({
      key,
      criterionId,
      clauseId,
      ask,
      slot,
      mode: checkMode(ch ?? {}),
      observations: slots[0]?.chunks?.get(criterionId)?.map(({ chunk, answers }, i) => ({
        chunk,
        a: answers[clauseId] ?? null,
        b: slots[1]?.chunks?.get(criterionId)?.[i]?.answers[clauseId] ?? null,
      })),

      positive: record?.a?.answers[clauseId] === true || record?.b?.answers[clauseId] === true,
      why: [
        crit?.question,
        ...[record?.a, record?.b].map((s) =>
          s ? `Vote ${s.answers[clauseId] ?? "unknown"}: ${s.why.slice(0, 720)}` : "No vote",
        ),
      ].join("\n"),
      quotes: evidence,
    });
  }
  return claims;
}

export function dedupeCuts(cuts: readonly CutCandidate[]): CutCandidate[] {
  const seen = new Map<string, CutCandidate>();
  for (const c of cuts) {
    const key = `${c.tag}\0${c.paths.join(",")}\0${c.what.toLowerCase().trim()}`;
    const prev = seen.get(key);
    if (!prev || c.estimatedLines > prev.estimatedLines) seen.set(key, c);
  }
  return [...seen.values()].sort((a, b) => b.estimatedLines - a.estimatedLines);
}

export async function carryForwardUntouched(
  merged: readonly MergedCriterion[],
  runsDir: string,
  slug: string,
  runId: string,
  isPartial: boolean,
  fullMap?: HealthMap,
  preloadedPrev?: StoredScoreboard | null,
  inputs?: Record<string, string>,
): Promise<MergedCriterion[]> {
  if (!isPartial) return [...merged];
  const prev =
    preloadedPrev !== undefined
      ? preloadedPrev
      : ((await loadLatestScoreboardEntry(runsDir, slug, runId))?.board ?? null);
  if (!prev) return [...merged];
  const freshIds = new Set(merged.map((c) => c.id));
  const validHashes = fullMap ? new Map(fullMap.criteria.map((c) => [c.id, criterionHash(c)])) : null;
  const carried = prev.criteria
    .filter((c) => {
      if (freshIds.has(c.id)) return false;
      if (!validHashes) return !inputs;
      if (inputs) return validHashes.has(c.id);
      const expected = validHashes.get(c.id);
      return expected !== undefined && expected === c.hash;
    })
    .map(({ resolvedClauses: _cleared, ...c }) => {
      const carried = { ...c, trend: "carried" as const };
      if (!inputs || (!c.stale && c.inputHash && inputs[c.id] === c.inputHash)) return carried;
      return {
        ...carried,
        stale: true,
        threshold: "uncertain" as const,
        gaps: { inputs: "Changed inputs require reassessment" },
        previous: c.stale ? c.previous : c.grade,
        grade: null,
        checks: {},
        a: null,
        b: null,
        measured: undefined,
        quotesByClause: {},
        single: false,
        disputed: false,
        failingClauses: [],
        defects: [],
      };
    });
  return [...merged, ...carried];
}

export function assembleScoreboard(opts: {
  runId: string;
  slug: string;
  sha: string;
  commitUrl: string | null;
  map?: HealthMap;
  models: { scorerA: string | null; scorerB: string | null; broad: string | null };
  merged: readonly MergedCriterion[];
  callersByFile: Record<string, string[]>;
}): { passing: number; counted: number; fixPacketCount: number; scoreboard: StoredScoreboard } {
  const areaKeys = [...new Set(opts.merged.map((c) => c.area))];
  const areaStats = Object.fromEntries(
    areaKeys.map((key) => [key, areaPassRatio(opts.merged.filter((c) => c.area === key))]),
  );
  const counted = opts.merged.filter((c) => c.counted);
  const passing = counted.filter((c) => certified(c)).length;
  const packets = buildFixPackets(opts.merged, opts.map?.hubs ?? [], opts.callersByFile);

  const scoreboard: StoredScoreboard = {
    runId: opts.runId,
    repo: opts.slug,
    at: new Date().toISOString(),
    sha: opts.sha,
    commitUrl: opts.commitUrl,
    models: opts.models,
    areas: areaStats,
    criteria: [...opts.merged],
    fixPackets: packets,
  };
  return { passing, counted: counted.length, fixPacketCount: packets.length, scoreboard };
}
