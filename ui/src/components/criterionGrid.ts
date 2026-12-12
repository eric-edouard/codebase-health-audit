export function groupRows<T>(items: T[], key: (item: T) => string) {
  const result = new Map<string, T[]>();
  for (const item of items) {
    const name = key(item);
    const group = result.get(name) ?? [];
    group.push(item);
    result.set(name, group);
  }
  return result;
}

export function criterionGrid<T extends { area: string; angle: string; id: string }>(tiles: T[]) {
  const angles = [...new Set(tiles.map((t) => t.angle))].sort();
  const rows = Array.from(
    groupRows(tiles, (t) => t.area),
    ([area, items]) => {
      const groups = groupRows(
        items.sort((a, b) => a.id.localeCompare(b.id)),
        (t) => t.angle,
      );
      return { area, cells: angles.map((angle) => ({ angle, checks: groups.get(angle) })) };
    },
  );
  return { angles, rows };
}
