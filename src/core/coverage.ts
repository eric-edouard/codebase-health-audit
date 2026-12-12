import { z } from "zod";
import type { AuditEvent } from "./events-schema";
import { type Observation, thresholdOf } from "./grades";
import type { MergedCriterion } from "./scoreboard-schema";

export const CoverageSchema = z.object({
  decisions: z
    .object({
      met: z.number(),
      below: z.number(),
      single: z.number(),
      uncertain: z.number(),
      fresh: z.number(),
      carried: z.number(),
      stale: z.number(),
      cached: z.number(),
      open: z.number(),
      unsupported: z.number(),
    })
    .optional(),
  incomplete: z.boolean(),
  ungraded: z.number(),
  total: z.number(),
  unruled: z.number(),
  failedSlots: z.array(z.string()),
  broad: z.enum(["off", "available", "failed", "missing"]),
  excluded: z.array(z.object({ id: z.string(), reason: z.string() })),
  implicitModes: z.number(),
  unknownUsage: z.boolean(),
});
export type Coverage = z.infer<typeof CoverageSchema>;

export function isCall(e: AuditEvent) {
  return e.type === "broad.done" || e.type === "scorer.done" || e.type === "checker.done";
}

export function partialUsage(events: readonly AuditEvent[]) {
  return events.some(
    (e) =>
      isCall(e) &&
      !("reused" in e && e.reused) &&
      (!e.usage || e.usage.incomplete || (e.ok === false && !e.usage.inputTokens && !e.usage.outputTokens)),
  );
}
export function auditCoverage(
  criteria: readonly (Observation & { trend?: string; gaps?: Record<string, string>; counted?: boolean })[],
  events: readonly AuditEvent[],
  unruled: number,
  excluded: Coverage["excluded"],
  implicitModes: number,
  requested: boolean,
): Coverage {
  criteria = criteria.filter((c) => c.counted !== false);
  const decisions = {
    met: 0,
    below: 0,
    single: 0,
    uncertain: 0,
    fresh: 0,
    carried: 0,
    stale: 0,
    cached: events.filter((e) => e.type === "scorer.done" && e.reused).length,
    open: 0,
    unsupported: 0,
  };
  for (const c of criteria) {
    decisions[thresholdOf(c)]++;
    decisions[c.stale ? "stale" : c.trend === "carried" ? "carried" : "fresh"]++;
    decisions.open += Object.keys(c.gaps ?? {}).length;
    if (c.single) decisions.unsupported++;
  }
  const ungraded = criteria.filter((c) => c.grade === null).length;
  const failedSlots = events.flatMap((e) =>
    (e.type === "scorer.done" || e.type === "checker.done") && e.ok === false ? [e.key] : [],
  );
  const result = events.find((e) => e.type === "broad.done");
  const broad = !requested ? "off" : !result ? "missing" : result.ok ? "available" : "failed";
  return {
    decisions,
    total: criteria.length,
    ungraded,
    failedSlots,
    unruled,
    broad,
    unknownUsage: partialUsage(events),
    excluded,
    implicitModes,
    incomplete:
      !criteria.length ||
      !!ungraded ||
      !!decisions.open ||
      !!decisions.unsupported ||
      !!failedSlots.length ||
      !!unruled ||
      broad === "failed" ||
      broad === "missing",
  };
}

export function decisionSummary(d: Coverage["decisions"]) {
  if (!d) return "";
  return `B or better confirmed for ${d.met} · ${d.below} below B · ${d.single} single-source decisions · ${d.uncertain} undecided · ${d.unsupported} single-source grades · ${d.open} evidence gaps · ${d.fresh} in scope · ${d.carried} carried · ${d.stale} stale · ${d.cached} cached slots`;
}
export function formatCoverage(c: Coverage) {
  return [
    c.incomplete ? "Incomplete audit" : "Complete audit",
    `${c.ungraded}/${c.total} ungraded`,
    decisionSummary(c.decisions),
    `${c.unruled} unruled`,
    c.failedSlots.length && `Failed: ${c.failedSlots.join(", ")}`,
    `Broad Read: ${c.broad}`,
    c.unknownUsage && "Usage incomplete (unknown calls)",
    c.implicitModes && `${c.implicitModes} checks defaulted to all`,
    ...c.excluded.map((x) => `${x.id} (${x.reason})`),
  ]
    .filter(Boolean)
    .join(" · ");
}

function gapEvents(events: AuditEvent[]) {
  const reasons = new Map<string, string>();
  const omitted = new Set<string>();
  for (const e of events) {
    if (e.type === "phase.changed")
      e.skippedClaims?.forEach((k) => {
        reasons.set(k, "No eligible checker or proof");
      });
    if (e.type === "checker.done")
      e.unresolved?.forEach((x) => {
        reasons.set(x.key, x.reason);
      });
    if (e.type === "scorer.done")
      e.omitted?.forEach((id) => {
        omitted.add(id);
      });
  }
  return { reasons, omitted };
}
export function explainGaps(rows: readonly MergedCriterion[], events: AuditEvent[], staticOnly: boolean) {
  const { reasons, omitted } = gapEvents(events);
  return rows.map((row) => {
    if (row.trend === "carried" || !row.gaps) return row;
    const gaps = { ...row.gaps };
    for (const [id, reason] of Object.entries(row.gaps)) {
      if (reason !== "Insufficient evidence" && reason !== "Scorers disagree") continue;
      const key = [row.id, id, claimSlot(row, id)].join("|");
      const detail = staticOnly ? "Static-only run" : reasons.get(key);
      gaps[id] = [reason, omitted.has(row.id) ? "Incomplete scorer assignment" : "", detail]
        .filter(Boolean)
        .join(" · ");
    }
    return { ...row, gaps };
  });
}

function claimSlot(row: MergedCriterion, id: string) {
  if (row.a?.answers[id] === false) return "a";
  return row.b?.answers[id] === false ? "b" : "missing";
}
