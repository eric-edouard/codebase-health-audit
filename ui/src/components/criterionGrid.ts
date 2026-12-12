import { GRADES } from "../../../src/core/grades";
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

// A display summary only. Keep missing grades visible without hiding known failures.
export function cellSummary<T extends { label: string; provisional?: boolean }>(items: T[]) {
  const letters: readonly string[] = GRADES;
  const graded = items.filter((t) => letters.includes(t.label));
  const primary =
    items.find((t) => t.label === "!") ??
    graded.reduce<T | undefined>(
      (worst, t) => (!worst || letters.indexOf(t.label) > letters.indexOf(worst.label) ? t : worst),
      undefined,
    ) ??
    items.find((t) => t.label === "⇄" || t.label === "···") ??
    items[0];
  return {
    primary,
    partial: !!graded.length && graded.length < items.length && primary?.label !== "!",
    provisional: !!primary?.provisional,
  };
}

export function subject(id: string) {
  const name = id.split(".").at(-1) ?? id;
  return name.replaceAll("-", " ");
}
