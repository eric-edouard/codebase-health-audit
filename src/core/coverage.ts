import { z } from "zod";
import type { AuditEvent } from "./events-schema";
import type { MergedCriterion } from "./scoreboard-schema";

export const CoverageSchema = z.object({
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

export function auditCoverage(
  criteria: readonly Pick<MergedCriterion, "grade">[],
  events: readonly AuditEvent[],
  unruled: number,
  excluded: Coverage["excluded"],
  implicitModes: number,
  requested: boolean,
): Coverage {
  const ungraded = criteria.filter((c) => c.grade === null).length;
  const failedSlots = events.flatMap((e) =>
    (e.type === "scorer.done" || e.type === "checker.done") && e.ok === false ? [e.key] : [],
  );
  const result = events.find((e) => e.type === "broad.done");
  const broad = !requested ? "off" : !result ? "missing" : result.ok ? "available" : "failed";
  const unknownUsage = events.some(
    (e) =>
      (e.type === "scorer.done" || e.type === "checker.done" || e.type === "broad.done") &&
      (e.usage?.incomplete || (e.ok === false && !e.usage?.inputTokens && !e.usage?.outputTokens)),
  );
  return {
    total: criteria.length,
    ungraded,
    failedSlots,
    unruled,
    broad,
    unknownUsage,
    excluded,
    implicitModes,
    incomplete:
      !criteria.length ||
      !!ungraded ||
      !!failedSlots.length ||
      !!unruled ||
      broad === "failed" ||
      broad === "missing",
  };
}

export function formatCoverage(c: Coverage) {
  return [
    c.incomplete ? "Incomplete audit" : "Complete audit",
    `${c.ungraded}/${c.total} ungraded`,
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
