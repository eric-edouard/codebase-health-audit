import type { DiscoveredModel } from "./types";

type ClauseState = "pass" | "fail" | "pending";

/** Canonical clause answer -> status mapping shared across pipeline events and UI views. */
export function clauseStateOf(value: boolean | null | undefined): ClauseState {
  if (value === true) return "pass";
  if (value === false) return "fail";
  return "pending";
}

/** Canonical rule: partial runs skip Broad Read unless explicitly enabled. */
export function defaultIncludeBroad(isPartial: boolean): boolean {
  return !isPartial;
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
  if (a?.tier === "fast" || b?.tier === "fast") {
    warnings.push("Too low for primary scoring: pick a middle-tier or top-tier model.");
  }
  if (broad && broad.tier !== "top") {
    warnings.push("Too low for Broad Read: pick a top-tier model.");
  }
  return warnings;
}
