import type { DiscoveryPayload } from "../../../src/shared/types";

type ScopeItem = { area: string; angle: string; excluded?: boolean; implicitModes?: number };
export function scopeSummary(
  d: Pick<DiscoveryPayload, "hasMap"> & { criteria?: ScopeItem[] },
  areas: string[],
  angles: string[],
) {
  const selected = d.criteria?.filter((c) => areas.includes(c.area) && angles.includes(c.angle));
  const excluded = selected?.filter((c) => c.excluded).length ?? 0;
  const implicit = selected?.reduce((sum, c) => sum + (c.implicitModes ?? 0), 0) ?? 0;
  const count = !d.hasMap ? undefined : !areas.length || !angles.length ? 0 : selected?.length;
  return { count, excluded, implicit };
}
