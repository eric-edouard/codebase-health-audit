import { describe, expect, test } from "bun:test";
import { BroadReadSchema } from "../src/core/broad-schema";
import { applyCriterionLineage, reconcileBroadLineage } from "../src/core/lineage";
import { MapSchema } from "../src/core/schemas";
import type { MergedCriterion, StoredScoreboard } from "../src/core/scoreboard-schema";

function sampleCriterion(overrides: Partial<MergedCriterion> = {}): MergedCriterion {
  return {
    id: "core.structure",
    area: "core",
    angle: "structure",
    question: "Clean layers?",
    hash: "h1",
    counted: true,
    grade: "C",
    previous: null,
    trend: "new",
    disputed: false,
    single: false,
    checks: { c1: false, c2: true, c3: null },
    failingClauses: [{ id: "c1", tier: "B", ask: "No cycles" }],
    quotesByClause: {},
    defects: [],
    a: null,
    b: null,
    ...overrides,
  };
}

describe("Compounding criterion lineage", () => {
  const map = MapSchema.parse({
    repo: "demo",
    areas: [{ key: "core", scope: ["src/**"] }],
    criteria: [
      {
        id: "core.structure",
        area: "core",
        angle: "structure",
        question: "Clean layers?",
        labels: { A: "a", B: "b", C: "c", D: "d", E: "e" },
        checks: [
          { id: "c1", grade: "B", ask: "No cycles" },
          { id: "c2", grade: "A", ask: "Small files" },
          { id: "c3", grade: "C", ask: "Single owner" },
        ],
      },
    ],
  });

  test("preserves firstSeenRunId across runs and null checks, emits resolvedClauses on pass, resets on hash change", () => {
    const run1Board: StoredScoreboard = {
      sha: "aaa",
      commitUrl: null,
      areas: {},
      criteria: [
        sampleCriterion({
          checks: { c1: false, c2: false, c3: false },
          clauseLineage: { c1: { firstSeenRunId: "run-1" }, c3: { firstSeenRunId: "run-0" } },
          defects: [
            {
              file: "src/a.ts",
              text: "bad()",
              criterion: "core.structure",
              harm: "leaks",
              slot: "a",
              confirmed: true,
              lineage: { firstSeenRunId: "run-0" },
            },
          ],
        }),
      ],
      fixPackets: [],
    };

    const run2 = applyCriterionLineage(
      [
        sampleCriterion({
          checks: { c1: true, c2: false, c3: null },
          defects: [
            {
              file: "src/a.ts",
              text: "bad()",
              criterion: "core.structure",
              harm: "reworded harm text",
              slot: "b",
              confirmed: true,
            },
          ],
        }),
      ],
      run1Board,
      "run-1",
      "run-2",
      map,
    );

    const crit = run2[0];
    expect(crit?.clauseLineage?.c2?.firstSeenRunId).toBe("run-1");
    expect(crit?.clauseLineage?.c3?.firstSeenRunId).toBe("run-0");
    expect(crit?.resolvedClauses).toEqual([
      { id: "c1", tier: "B", ask: "No cycles", firstSeenRunId: "run-1" },
    ]);
    expect(crit?.defects[0]?.lineage?.firstSeenRunId).toBe("run-0");

    // Hash change resets lineage
    const reset = applyCriterionLineage(
      [sampleCriterion({ hash: "h2", checks: { c1: false, c2: true, c3: true } })],
      run1Board,
      "run-1",
      "run-3",
      map,
    );
    expect(reset[0]?.clauseLineage?.c1?.firstSeenRunId).toBe("run-3");
    expect(reset[0]?.resolvedClauses).toBeUndefined();
  });
});

describe("Compounding Broad Read lineage", () => {
  test("compounds silently omitted risks for 1 run, auto-resolves on 2nd omission or removed areas, and enforces open-wins", () => {
    const prev = BroadReadSchema.parse({
      headline: "Run 1",
      systemicRisks: [
        {
          id: "kept-risk",
          title: "Kept risk",
          severity: "high",
          areas: ["core"],
          summary: "still open",
          lineage: { firstSeenRunId: "run-0" },
        },
        {
          id: "omitted-once",
          title: "Omitted once",
          severity: "medium",
          areas: ["core"],
          summary: "dropped by model",
          lineage: { firstSeenRunId: "run-1" },
        },
        {
          id: "omitted-twice",
          title: "Omitted twice",
          severity: "low",
          areas: ["core"],
          summary: "already unconfirmed once",
          lineage: { firstSeenRunId: "run-0", unconfirmedCount: 1 },
        },
        {
          id: "gone-area",
          title: "Old area risk",
          severity: "low",
          areas: ["deleted-area"],
          summary: "area removed",
          lineage: { firstSeenRunId: "run-0" },
        },
      ],
      cleanCuts: [
        {
          tag: "delete",
          what: "old helper",
          replacement: "nothing",
          paths: ["src/b.ts", "src/a.ts"],
          estimatedLines: 40,
          lineage: { firstSeenRunId: "run-0" },
        },
      ],
    });

    const curr = BroadReadSchema.parse({
      headline: "Run 2",
      systemicRisks: [
        { id: "kept-risk", title: "Kept risk", severity: "high", areas: ["core"], summary: "updated" },
        { id: "brand-new", title: "Brand new", severity: "medium", areas: ["core"], summary: "new" },
      ],
      resolvedRisks: [
        { id: "kept-risk", title: "Kept risk", severity: "high", areas: ["core"], resolutionNote: "dup" },
        {
          id: "unknown-id",
          title: "Ghost",
          severity: "low",
          areas: ["core"],
          resolutionNote: "hallucinated",
        },
      ],
      cleanCuts: [
        {
          tag: "delete",
          what: "reworded helper title",
          replacement: "nothing",
          paths: ["src/a.ts", "src/b.ts"],
          estimatedLines: 40,
        },
        { tag: "shrink", what: "pathless cut", replacement: "inline", paths: [], estimatedLines: 10 },
      ],
    });

    const out = reconcileBroadLineage(curr, prev, "run-1", "run-2", new Set(["core"]));
    const byId = new Map(out.systemicRisks.map((r) => [r.id, r]));
    expect(byId.get("kept-risk")?.lineage?.firstSeenRunId).toBe("run-0");
    expect(byId.get("brand-new")?.lineage?.firstSeenRunId).toBe("run-2");
    expect(byId.get("omitted-once")?.lineage).toEqual({ firstSeenRunId: "run-1", unconfirmedCount: 1 });
    expect(byId.has("omitted-twice")).toBe(false);
    expect(byId.has("gone-area")).toBe(false);

    const resolvedIds = out.resolvedRisks.map((r) => r.id).sort();
    expect(resolvedIds).toEqual(["gone-area", "omitted-twice"]);

    const matchedCut = out.cleanCuts.find((c) => c.paths.length === 2);
    expect(matchedCut?.lineage?.firstSeenRunId).toBe("run-0");
    const pathlessCut = out.cleanCuts.find((c) => c.paths.length === 0);
    expect(pathlessCut?.lineage).toBeUndefined();
  });
});
