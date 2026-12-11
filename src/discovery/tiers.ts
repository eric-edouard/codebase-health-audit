import type { DiscoveredModel, ThinkingEffort } from "./providers";

interface SelectedModel {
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
  const second = pool.find((m) => m.provider !== first.provider);
  if (!second) return null;

  const top = discovered.find((m) => m.tier === "top") ?? first;
  return {
    scorerA: { model: first, effort: first.defaultEffort },
    scorerB: { model: second, effort: second.defaultEffort },
    broad: { model: top, effort: top.defaultEffort },
  };
}
