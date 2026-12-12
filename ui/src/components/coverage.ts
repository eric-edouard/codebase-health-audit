import { auditCoverage, type Coverage, decisionSummary } from "../../../src/core/coverage";
import type { MergedCriterion } from "../../../src/core/scoreboard-schema";
import type { AuditEvent, RunDetail } from "../../../src/shared/types";

type Call = Extract<AuditEvent, { type: "checker.done" | "broad.done" | "scorer.done" }>;
function isCall(e: AuditEvent): e is Call {
  return e.type === "broad.done" || e.type === "scorer.done" || e.type === "checker.done";
}

export function partialUsage(events: AuditEvent[]) {
  return events.some(
    (e) =>
      isCall(e) &&
      !("reused" in e && e.reused) &&
      (!e.usage || e.usage.incomplete || (e.ok === false && !e.usage.inputTokens && !e.usage.outputTokens)),
  );
}
function broadStatus({ scoreboard, events = [], broadMeta, broadRead }: RunDetail) {
  const inherited = broadMeta?.carriedFromRunId;
  const model = events.find((e) => e.type === "run.started")?.models ?? scoreboard?.models;
  const failed = events.some((e) => e.type === "broad.done" && !e.ok);
  const requested = model?.broad || events.some((e) => e.type === "broad.started" || e.type === "broad.done");
  let label = model?.broad === null ? "off" : "unavailable";
  if (requested) label = "requested but unavailable";
  if (broadRead && !inherited) label = "available";
  if (failed) label = "failed";
  return {
    broad: label + (inherited ? ` · inherited report from ${inherited}` : ""),
    missingBroad: !!requested && label !== "available",
  };
}
function checkerSummary(events: AuditEvent[]) {
  let unruled = 0,
    total = 0;
  const reasons: string[] = [];
  for (const e of events) {
    if (e.type !== "checker.done") continue;
    total += e.confirmed + e.refuted + e.unruled;
    unruled += e.unruled;
    if (e.unresolved?.length) {
      reasons.push(...e.unresolved.map((x) => `${x.key} · ${x.reason}`));
      continue;
    }
    if (e.unruled)
      reasons.push(
        e.key +
          " · " +
          e.unruled +
          " unruled · " +
          (e.error || (e.ok === false ? "checker failed" : "reason unknown")),
      );
  }
  return { unruled, total, reasons };
}

// Older runs saved grades but no clause-level proof or cache accounting.
function legacyDecisions(d: Coverage["decisions"]) {
  if (!d) return "";
  return `Reconstructed from saved grades · ${d.met} B or better · ${d.below} below B · ${d.single} single source · ${d.uncertain} undecided · ${d.carried} carried · ${d.stale} stale`;
}

export function coverage(detail: RunDetail) {
  const { scoreboard, events = [] } = detail;
  const done = events.find((e) => e.type === "run.done");
  const checker = checkerSummary(events);
  const { broad, missingBroad } = broadStatus(detail);
  const saved = scoreboard?.coverage ?? done?.coverage;
  const summary =
    saved ??
    auditCoverage(scoreboard?.criteria ?? [], events, done?.unruled ?? checker.unruled, [], 0, missingBroad);
  const recorded = saved?.decisions ?? done?.coverage?.decisions;
  const inferred =
    summary.decisions ??
    (scoreboard ? auditCoverage(scoreboard.criteria, [], 0, [], 0, false).decisions : undefined);
  const calls = events.filter(isCall).filter((e) => e.ok === false);
  const failures = calls.map(
    (e) => `${e.type === "broad.done" ? "Broad Read" : e.key} failed${e.error ? ` · ${e.error}` : ""}`,
  );
  const error = events.find((e) => e.type === "run.failed");
  if (error) failures.push(error.error);
  const unknownUsage = summary.unknownUsage || !!scoreboard?.usage?.total.incomplete || partialUsage(events);
  const failedTools = new Set([
    ...(detail.staticDossier?.tools ?? []).filter((t) => t.status === "failed").map((t) => t.tool),
    ...events.flatMap((e) => (e.type === "static.tool.done" && e.status === "failed" ? [e.tool] : [])),
  ]);
  return {
    failedTools: [...failedTools],
    decisions: recorded ? decisionSummary(recorded) : legacyDecisions(inferred),
    total: summary.total,
    missing: summary.ungraded,
    excluded: summary.excluded,
    failures,
    unknownUsage,
    broad,
    checker,
    unresolved: summary.unruled,
    incomplete: failedTools.size > 0 || summary.incomplete || !!error || missingBroad || !scoreboard,
  };
}

export function missingReason(c: MergedCriterion) {
  if (c.gaps && Object.keys(c.gaps).length)
    return Object.entries(c.gaps)
      .map(([id, reason]) => `${id} · ${reason}`)
      .join("; ");
  const unanswered = Object.keys(c.checks).filter((id) => c.checks[id] === null);
  if (!unanswered.length) return "No grade recorded. Reason unknown.";
  const disputed = unanswered.filter(
    (id) => c.a?.answers[id] != null && c.b?.answers[id] != null && c.a.answers[id] !== c.b.answers[id],
  );
  return (
    "Unresolved checks: " +
    unanswered.join(", ") +
    (disputed.length ? `. Scorers disagreed on ${disputed.join(", ")}` : ". Reason unknown.")
  );
}
