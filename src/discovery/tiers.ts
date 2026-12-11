import {
  type DiscoveredModel,
  discoverLocalProviders,
  flattenDiscoveredModels,
  type ThinkingEffort,
} from "./providers";

export interface SelectedModel {
  model: DiscoveredModel;
  effort: ThinkingEffort;
}

interface AuditModelSelection {
  scorerA: SelectedModel;
  scorerB: SelectedModel;
  broad: SelectedModel | null;
}

/**
 * Strictly resolve a requested model ID against locally discovered models.
 * Throws a clear error listing all discovered models if there is no exact match.
 */
// fallow-ignore-next-line unused-export
export function resolveExactModel(
  requestedId: string,
  discovered: readonly DiscoveredModel[],
  effortOverride?: ThinkingEffort,
): SelectedModel {
  const match = discovered.find((m) => m.id === requestedId);
  if (!match) {
    const available = discovered.map((m) => `${m.id} (${m.provider})`).join(", ") || "none installed";
    throw new Error(`Model "${requestedId}" not found on this machine. Discovered: ${available}`);
  }
  return { model: match, effort: effortOverride ?? match.defaultEffort };
}

/** Pick the recommended cross-provider scorer pair (middle tier) + top-tier broad model. */
export function recommendModels(discovered: readonly DiscoveredModel[]): AuditModelSelection | null {
  const middle = discovered.filter((m) => m.tier === "middle");
  const pool = middle.length >= 2 ? middle : discovered;
  const first = pool[0];
  if (!first) return null;
  const second = pool.find((m) => m.provider !== first.provider) ?? pool[1];
  if (!second) return null;

  const top = discovered.find((m) => m.tier === "top") ?? first;
  return {
    scorerA: { model: first, effort: first.defaultEffort },
    scorerB: { model: second, effort: second.defaultEffort },
    broad: { model: top, effort: top.defaultEffort },
  };
}

/** Non-blocking suitability warnings for the UI / CLI when a user overrides recommended models. */
export function suitabilityWarnings(selection: {
  scorerA?: DiscoveredModel | null;
  scorerB?: DiscoveredModel | null;
  broad?: DiscoveredModel | null;
}): string[] {
  const warnings: string[] = [];
  if (selection.scorerA && selection.scorerB && selection.scorerA.provider === selection.scorerB.provider) {
    warnings.push(
      `Scorer A and Scorer B are both on ${selection.scorerA.provider}. Cross-provider scoring catches more blind spots.`,
    );
  }
  if (selection.scorerA?.tier === "fast") {
    warnings.push(
      `${selection.scorerA.id} is a fast-tier model; it may miss subtle architecture issues as Scorer A.`,
    );
  }
  if (selection.scorerB?.tier === "fast") {
    warnings.push(
      `${selection.scorerB.id} is a fast-tier model; it may miss subtle architecture issues as Scorer B.`,
    );
  }
  if (selection.broad?.tier === "fast") {
    warnings.push(
      `${selection.broad.id} is a fast-tier model; Broad Read works best with a top-tier reasoning model.`,
    );
  }
  return warnings;
}

/** Resolve run models (CLI flags or server request): exact IDs win, else the recommendation; `broadModel: null` skips Broad Read. */
export async function resolveRunModels(opts: {
  staticOnly?: boolean;
  scorerA?: string;
  scorerB?: string;
  broadModel?: string | null;
  effort?: ThinkingEffort;
}): Promise<{ scorerA?: SelectedModel; scorerB?: SelectedModel; broadModel: SelectedModel | null }> {
  if (opts.staticOnly) return { broadModel: null };
  const models = flattenDiscoveredModels(await discoverLocalProviders());
  const rec = recommendModels(models);
  const pick = (id: string | undefined, fallback: SelectedModel | undefined) =>
    id ? resolveExactModel(id, models, opts.effort) : fallback;
  return {
    scorerA: pick(opts.scorerA, rec?.scorerA),
    scorerB: pick(opts.scorerB, rec?.scorerB),
    broadModel: opts.broadModel === null ? null : (pick(opts.broadModel, rec?.broad ?? undefined) ?? null),
  };
}
