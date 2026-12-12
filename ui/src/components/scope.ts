import type { DiscoveryPayload } from "../../../src/shared/types";

export function scopeSummary(
  d: Pick<DiscoveryPayload, "hasMap" | "criteria">,
  areas: string[],
  angles: string[],
) {
  if (!d.hasMap) return undefined;
  if (!areas.length || !angles.length) return 0;
  return d.criteria?.filter((c) => areas.includes(c.area) && angles.includes(c.angle)).length;
}
