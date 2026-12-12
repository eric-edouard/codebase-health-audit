import { expect, test } from "bun:test";
import { join } from "node:path";
import { MapSchema, type RawScore } from "../src/core/schemas";
import { StoredScoreboardSchema } from "../src/core/scoreboard-schema";
import { mergeAllCriteria } from "../src/engine/pipeline-settle";
import type { ScoredSlotData } from "../src/engine/scoring";

// Opt-in replay of validated, reduced inputs. No repository checkout or command execution.
const dir = process.env.HEALTH_REPLAY_DIR;
test.skipIf(!dir)("saved settlement reproduces every selected letter and B decision", async () => {
  if (!dir) throw new Error("Missing run directory");
  const read = (name: string) => Bun.file(join(dir, name)).json();
  const evidence = await read("evidence.json");
  const saved = await read("settlement.json");
  const board = StoredScoreboardSchema.parse(await read("scoreboard.json"));
  const map = MapSchema.parse(evidence.map);
  const selected = new Set<string>(evidence.selected);
  const criteria = map.criteria.filter((c) => selected.has(c.id));
  expect(criteria.length).toBeGreaterThan(0);
  expect(criteria).toHaveLength(selected.size);
  const slot = (entries: Array<[string, RawScore["grades"][number]]>): ScoredSlotData => ({
    byCriterion: new Map(entries),
    cuts: [],
    defects: [],
  });
  const result = mergeAllCriteria(
    { ...map, criteria },
    evidence.staticByCriterion,
    slot(saved.slotA),
    slot(saved.slotB),
    saved.rulings,
    evidence.measuredOutcomes,
  );
  const rows = new Map(board.criteria.filter((c) => c.trend !== "carried").map((c) => [c.id, c]));
  expect(rows.size).toBe(criteria.length);
  for (const { id, hash, grade, single, threshold, checks } of result.merged) {
    expect(rows.get(id)).toMatchObject({ hash, grade, single, threshold, checks });
  }
  expect(board.coverage?.unruled).toBe(result.unruled.length);
});
