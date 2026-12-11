import type { BroadRead, CutCandidate } from "./broad-schema";
import type { Lineage } from "./lineage-schema";
import type { HealthMap } from "./schemas";
import type { MergedCriterion, StoredScoreboard } from "./scoreboard-schema";

export function slugifyRiskId(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || "risk";
}

function defectKey(d: { criterion: string; file: string }): string {
  return `${d.criterion}\0${d.file}`;
}

function cutMatchKey(c: Pick<CutCandidate, "tag" | "paths">): string | null {
  if (c.paths.length === 0) return null;
  return `${c.tag}\0${[...c.paths].sort().join(",")}`;
}

function previousFirstSeen(
  clauseId: string,
  prevCrit: MergedCriterion | undefined,
  prevRunId: string | null,
): string | null {
  if (!prevCrit || !prevRunId) return null;
  const prevLin = prevCrit.clauseLineage?.[clauseId];
  if (prevLin) return prevLin.firstSeenRunId;
  return prevCrit.checks[clauseId] === false ? prevRunId : null;
}

function stampDefectLineage(
  defects: MergedCriterion["defects"],
  matchedPrev: MergedCriterion | undefined,
  prevRunId: string | null,
  currentRunId: string,
): MergedCriterion["defects"] {
  const prevDefects = new Map<string, string>();
  if (matchedPrev && prevRunId) {
    for (const d of matchedPrev.defects) {
      prevDefects.set(defectKey(d), d.lineage?.firstSeenRunId ?? prevRunId);
    }
  }
  return defects.map((d) => ({
    ...d,
    lineage: { firstSeenRunId: prevDefects.get(defectKey(d)) ?? currentRunId },
  }));
}

function applyOneCriterionLineage(
  crit: MergedCriterion,
  prevCrit: MergedCriterion | undefined,
  prevRunId: string | null,
  currentRunId: string,
  mapCrit: HealthMap["criteria"][number] | undefined,
): MergedCriterion {
  const matchedPrev = prevCrit && prevCrit.hash === crit.hash ? prevCrit : undefined;
  const clauseLineage: Record<string, Lineage> = {};
  const resolvedClauses: NonNullable<MergedCriterion["resolvedClauses"]> = [];
  const checksById = new Map((mapCrit?.checks ?? []).map((ch) => [ch.id, ch]));

  for (const [clauseId, val] of Object.entries(crit.checks)) {
    const prevFirst = previousFirstSeen(clauseId, matchedPrev, prevRunId);
    if (val === false) {
      clauseLineage[clauseId] = { firstSeenRunId: prevFirst ?? currentRunId };
    } else if (val === null && prevFirst) {
      clauseLineage[clauseId] = { firstSeenRunId: prevFirst };
    } else if (val === true && prevFirst) {
      const def = checksById.get(clauseId);
      resolvedClauses.push({
        id: clauseId,
        tier: def?.grade ?? "B",
        ask: def?.ask ?? clauseId,
        firstSeenRunId: prevFirst,
      });
    }
  }

  return {
    ...crit,
    ...(Object.keys(clauseLineage).length > 0 ? { clauseLineage } : {}),
    ...(resolvedClauses.length > 0 ? { resolvedClauses } : {}),
    defects: stampDefectLineage(crit.defects, matchedPrev, prevRunId, currentRunId),
  };
}

/** Stamp `firstSeenRunId` and `resolvedClauses` on freshly scored criteria (leaving carried cells untouched). */
export function applyCriterionLineage(
  freshCriteria: readonly MergedCriterion[],
  prevBoard: StoredScoreboard | null,
  prevRunId: string | null,
  currentRunId: string,
  map?: HealthMap,
): MergedCriterion[] {
  const prevById = new Map((prevBoard?.criteria ?? []).map((c) => [c.id, c]));
  const mapById = new Map((map?.criteria ?? []).map((c) => [c.id, c]));
  return freshCriteria.map((c) =>
    applyOneCriterionLineage(c, prevById.get(c.id), prevRunId, currentRunId, mapById.get(c.id)),
  );
}

function stampCutLineage<T extends CutCandidate>(
  cuts: readonly T[],
  prevFirstSeen: ReadonlyMap<string, string>,
  currentRunId: string,
): T[] {
  return cuts.map((c) => {
    const key = cutMatchKey(c);
    if (!key) return c;
    return { ...c, lineage: { firstSeenRunId: prevFirstSeen.get(key) ?? currentRunId } };
  });
}

function carryOrAutoResolveOmitted(
  prevRisks: ReadonlyMap<string, BroadRead["systemicRisks"][number]>,
  openIds: ReadonlySet<string>,
  resolvedIds: ReadonlySet<string>,
  prevRunId: string | null,
  currentRunId: string,
  activeAreas: ReadonlySet<string>,
  systemicRisks: BroadRead["systemicRisks"],
  resolvedRisks: BroadRead["resolvedRisks"],
): void {
  for (const [id, prev] of prevRisks) {
    if (openIds.has(id) || resolvedIds.has(id)) continue;
    const firstSeenRunId = prev.lineage?.firstSeenRunId ?? prevRunId ?? currentRunId;
    const areasGone =
      prev.areas.length > 0 && activeAreas.size > 0 && prev.areas.every((a) => !activeAreas.has(a));
    if (areasGone) {
      resolvedRisks.push({
        id,
        title: prev.title,
        severity: prev.severity,
        areas: prev.areas,
        firstSeenRunId,
        resolutionNote: "Affected areas are no longer in the health map.",
      });
      continue;
    }
    const nextUnconfirmed = (prev.lineage?.unconfirmedCount ?? 0) + 1;
    if (nextUnconfirmed >= 2) {
      resolvedRisks.push({
        id,
        title: prev.title,
        severity: prev.severity,
        areas: prev.areas,
        firstSeenRunId,
        resolutionNote: "Not observed in 2 consecutive full audits.",
      });
    } else {
      systemicRisks.push({ ...prev, id, lineage: { firstSeenRunId, unconfirmedCount: nextUnconfirmed } });
    }
  }
}

function indexPreviousRisks(previous: BroadRead | null, prevRunId: string | null) {
  const prevRisks = new Map<string, BroadRead["systemicRisks"][number]>();
  if (!previous || !prevRunId) return prevRisks;
  for (const r of previous.systemicRisks) {
    const id = r.id ?? slugifyRiskId(r.title);
    prevRisks.set(id, { ...r, id });
  }
  return prevRisks;
}

function indexPreviousCuts(previous: BroadRead | null, prevRunId: string | null): Map<string, string> {
  const prevCuts = new Map<string, string>();
  if (!previous || !prevRunId) return prevCuts;
  for (const c of [...previous.cleanCuts, ...previous.needsOwnerDecision]) {
    const key = cutMatchKey(c);
    if (key) prevCuts.set(key, c.lineage?.firstSeenRunId ?? prevRunId);
  }
  return prevCuts;
}

/** Reconcile Broad Read risks & cuts against the previous Broad Read, compounding silently omitted risks. */
export function reconcileBroadLineage(
  current: BroadRead,
  previous: BroadRead | null,
  prevRunId: string | null,
  currentRunId: string,
  activeAreas: ReadonlySet<string>,
): BroadRead {
  const prevRisks = indexPreviousRisks(previous, prevRunId);
  const openIds = new Set<string>();
  const systemicRisks: BroadRead["systemicRisks"] = [];
  for (const r of current.systemicRisks) {
    const id = r.id ?? slugifyRiskId(r.title);
    if (openIds.has(id)) continue;
    openIds.add(id);
    const prev = prevRisks.get(id);
    const firstSeenRunId = prev && prevRunId ? (prev.lineage?.firstSeenRunId ?? prevRunId) : currentRunId;
    systemicRisks.push({ ...r, id, lineage: { firstSeenRunId } });
  }

  const resolvedIds = new Set<string>();
  const resolvedRisks: BroadRead["resolvedRisks"] = [];
  for (const rr of current.resolvedRisks) {
    const prev = prevRisks.get(rr.id);
    if (!prev || !prevRunId || openIds.has(rr.id) || resolvedIds.has(rr.id)) continue;
    resolvedIds.add(rr.id);
    resolvedRisks.push({ ...rr, firstSeenRunId: prev.lineage?.firstSeenRunId ?? prevRunId });
  }

  carryOrAutoResolveOmitted(
    prevRisks,
    openIds,
    resolvedIds,
    prevRunId,
    currentRunId,
    activeAreas,
    systemicRisks,
    resolvedRisks,
  );

  const prevCuts = indexPreviousCuts(previous, prevRunId);
  return {
    ...current,
    systemicRisks,
    resolvedRisks,
    cleanCuts: stampCutLineage(current.cleanCuts, prevCuts, currentRunId),
    needsOwnerDecision: stampCutLineage(current.needsOwnerDecision, prevCuts, currentRunId),
  };
}
