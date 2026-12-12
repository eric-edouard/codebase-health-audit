import type { FixPacket } from "../core/scoreboard-schema";
import type { TokenUsage } from "../core/usage";
import type { DiscoveredModel } from "./types";

type ClauseState = "pass" | "fail" | "pending";

/** Canonical clause answer -> status mapping shared across pipeline events and UI views. */
export function clauseStateOf(value: boolean | null | undefined): ClauseState {
  if (value === true) return "pass";
  if (value === false) return "fail";
  return "pending";
}

const runUrl = (repoSlug: string, runId: string) =>
  `/api/runs/${encodeURIComponent(repoSlug)}/${encodeURIComponent(runId)}`;

/** SSE endpoint of one run's live event stream. */
export function runStreamUrl(repoSlug: string, runId: string): string {
  return `${runUrl(repoSlug, runId)}/stream`;
}

/** Endpoint that asks one run's worker to change a provider's concurrency limit. */
export function runLimitUrl(repoSlug: string, runId: string): string {
  return `${runUrl(repoSlug, runId)}/limit`;
}

/** Whether Broad Read is enabled by default for a full vs partial-scope audit. */
export function shouldIncludeBroadByDefault(isPartial: boolean): boolean {
  return !isPartial;
}

/** Whether a model's tier is below the recommended floor for a given audit role. */
export function isModelBelowFloor(model: Pick<DiscoveredModel, "tier">, role: "scorer" | "broad"): boolean {
  return role === "broad" ? model.tier !== "top" : model.tier === "fast";
}

/** Canonical model-pair suitability warnings shared between server, CLI, and UI. */
export function suitabilityWarnings(
  a: Pick<DiscoveredModel, "cli" | "tier"> | null | undefined,
  b: Pick<DiscoveredModel, "cli" | "tier"> | null | undefined,
  broad: Pick<DiscoveredModel, "tier"> | null | undefined,
): string[] {
  const warnings: string[] = [];
  if (a && b && a.cli === b.cli) {
    warnings.push(`Scorer A and Scorer B are both on ${a.cli}. Cross-provider pairs catch more blind spots.`);
  }
  if ((a && isModelBelowFloor(a, "scorer")) || (b && isModelBelowFloor(b, "scorer"))) {
    warnings.push("Too low for primary scoring: pick a middle-tier or top-tier model.");
  }
  if (broad && isModelBelowFloor(broad, "broad")) {
    warnings.push("Too low for Broad Read: pick a top-tier model.");
  }
  return warnings;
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

export function mergeTokenUsage(prev: TokenUsage | null, next: TokenUsage): TokenUsage {
  if (!prev) return { ...next };
  return {
    inputTokens: prev.inputTokens + next.inputTokens,
    cachedInputTokens: prev.cachedInputTokens + next.cachedInputTokens,
    cacheWriteTokens: prev.cacheWriteTokens + next.cacheWriteTokens,
    outputTokens: prev.outputTokens + next.outputTokens,
    costUsd: Math.round((prev.costUsd + next.costUsd) * 100_000) / 100_000,
    estimated: prev.estimated || next.estimated,
  };
}

/** Compact human-readable token count (e.g. 142.3k, 1.2M). */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/** Format an estimated or provider-reported USD cost cleanly. */
export function formatCostUsd(usd: number, estimated?: boolean): string {
  const prefix = estimated ? "~$" : "$";
  if (usd < 0.01 && usd > 0) return `${prefix}${usd.toFixed(4)}`;
  return `${prefix}${usd.toFixed(2)}`;
}

/** Compact UTC timestamp `YYYY-MM-DD HH:MM` shared across UI timeline, lineage pills, and Markdown reports. */
export function shortDate(iso: string): string {
  return iso.slice(0, 16).replace("T", " ");
}

/** Resolve a run ID to its short date label and whether it exists in the known run list. */
export function formatRunLabel(
  runId: string,
  runs: readonly { runId: string; at: string }[],
): { label: string; found: boolean } {
  const hit = runs.find((r) => r.runId === runId);
  return hit ? { label: shortDate(hit.at), found: true } : { label: runId.slice(0, 10), found: false };
}
