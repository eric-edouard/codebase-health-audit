import { auditCoverage, decisionSummary } from "../../../src/core/coverage";
import type { MergedCriterion } from "../../../src/core/scoreboard-schema";
import type { AuditEvent, RunDetail } from "../../../src/shared/types";

type Call = Extract<AuditEvent, { type: "checker.done" | "broad.done" | "scorer.done" }>;
function failedCall(e: AuditEvent): e is Call {
  return (e.type === "broad.done" || e.type === "scorer.done" || e.type === "checker.done") && e.ok === false;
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

export function coverage(detail: RunDetail) {
  const { scoreboard, events = [] } = detail;
  const done = events.find((e) => e.type === "run.done");
  const checker = checkerSummary(events);
  const { broad, missingBroad } = broadStatus(detail);
  const summary =
    scoreboard?.coverage ??
    done?.coverage ??
    auditCoverage(scoreboard?.criteria ?? [], events, done?.unruled ?? checker.unruled, [], 0, missingBroad);
  const calls = events.filter(failedCall);
  const failures = calls.map(
    (e) => `${e.type === "broad.done" ? "Broad Read" : e.key} failed${e.error ? ` · ${e.error}` : ""}`,
  );
  const error = events.find((e) => e.type === "run.failed");
  if (error) failures.push(error.error);
  const unknownUsage =
    summary.unknownUsage ||
    !!scoreboard?.usage?.total.incomplete ||
    calls.some(
      ({ usage: u }) => !u || !(u.inputTokens + u.cachedInputTokens + u.cacheWriteTokens + u.outputTokens),
    );
  return {
    decisions: decisionSummary(summary.decisions),
    missing: summary.ungraded,
    excluded: summary.excluded,
    failures,
    unknownUsage,
    broad,
    checker,
    unresolved: summary.unruled,
    incomplete: summary.incomplete || !!error || missingBroad || !scoreboard,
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
