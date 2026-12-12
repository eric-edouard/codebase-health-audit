import { shouldIncludeBroadByDefault, supportsBroad } from "../shared/policy";
import type { EffortLevel as ThinkingEffort } from "../shared/types";
import { type DiscoveredModel, discoverLocalProviders, flattenDiscoveredModels } from "./providers";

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
function resolveExactModel(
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
  const second = pool.find((m) => m.cli !== first.cli) ?? pool[1];
  if (!second) return null;

  const top = discovered.find((m) => m.tier === "top" && supportsBroad(m)) ?? discovered.find(supportsBroad);
  return {
    scorerA: { model: first, effort: first.defaultEffort },
    scorerB: { model: second, effort: second.defaultEffort },
    broad: top ? { model: top, effort: top.defaultEffort } : null,
  };
}

/** Resolve run models (CLI flags or server request): exact IDs win, else the recommendation; `broadModel: null` skips Broad Read. */
export async function resolveRunModels(opts: {
  staticOnly?: boolean;
  scorerA?: string;
  scorerB?: string;
  broadModel?: string | null;
  effort?: ThinkingEffort;
  areas?: string | readonly string[];
  angles?: string | readonly string[];
}): Promise<{ scorerA?: SelectedModel; scorerB?: SelectedModel; broadModel: SelectedModel | null }> {
  if (opts.staticOnly) return { broadModel: null };
  const models = flattenDiscoveredModels(await discoverLocalProviders());
  const rec = recommendModels(models);
  const isPartial = Boolean(opts.areas?.length || opts.angles?.length);
  const pick = (id: string | undefined, fallback: SelectedModel | undefined) =>
    id ? resolveExactModel(id, models, opts.effort) : fallback;
  return {
    scorerA: pick(opts.scorerA, rec?.scorerA),
    scorerB: pick(opts.scorerB, rec?.scorerB),
    broadModel:
      opts.broadModel === null || (opts.broadModel === undefined && !shouldIncludeBroadByDefault(isPartial))
        ? null
        : (pick(opts.broadModel, rec?.broad ?? undefined) ?? null),
  };
}
