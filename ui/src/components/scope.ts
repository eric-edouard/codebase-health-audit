import type { DiscoveryPayload } from "../../../src/shared/types";

export function scopeSummary(
  d: Pick<DiscoveryPayload, "hasMap" | "criteria">,
  areas: string[],
  angles: string[],
) {
  if (!d.hasMap) return undefined;
  const selected = d.criteria?.filter((c) => areas.includes(c.area) && angles.includes(c.angle));
  const included = selected?.filter((c) => !c.excluded);
  return {
    count: !areas.length || !angles.length ? 0 : included?.length,
    excluded: selected?.filter((c) => c.excluded).length ?? 0,
    implicit: included?.reduce((n, c) => n + (c.implicitModes ?? 0), 0) ?? 0,
  };
}
