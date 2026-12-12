import { describe, expect, test } from "bun:test";
import { renderHealthBadges, renderReadmeBadgesBlock } from "../src/core/badges";
import { BroadReadSchema } from "../src/core/broad-schema";
import { renderDashboardMarkdown, renderRunMarkdown } from "../src/core/markdown";
import { mergeCriterion } from "../src/core/merge";
import { PublishConfigSchema } from "../src/core/publish-schema";
import type { Criterion } from "../src/core/schemas";
import type { StoredScoreboard } from "../src/core/scoreboard-schema";
import type { RunDetail, RunListEntry } from "../src/shared/types";

function sampleScoreboard(): StoredScoreboard {
  return {
    runId: "2026-12-12T08-00-00-000Z",
    repo: "demo",
    sha: "abc1234567890",
    commitUrl: "https://github.com/org/demo/commit/abc1234567890",
    at: "2026-12-12T08:00:00.000Z",
    models: { scorerA: "claude-sonnet-5-5", scorerB: "gpt-6.1-sol", broad: "claude-opus-5-5" },
    areas: {
      core: { passing: 1, counted: 2, worst: "C" },
    },
    criteria: [
      {
        id: "core.scale.cap",
        area: "core",
        angle: "scale",
        question: "Are queries bounded?",
        hash: "h1",
        counted: true,
        grade: "C",
        previous: "D",
        trend: "better",
        disputed: false,
        single: false,
        checks: { limit: false, page: true },
        clauseLineage: { limit: { firstSeenRunId: "2026-12-11T08-00-00-000Z" } },
        resolvedClauses: [
          { id: "page", tier: "C", ask: "Queries paginate", firstSeenRunId: "2026-12-11T08-00-00-000Z" },
        ],
        failingClauses: [{ id: "limit", tier: "B", ask: "Every list query sets a LIMIT" }],
        quotesByClause: { limit: [{ file: "src/db.ts", line: 12, text: "SELECT * FROM items" }] },
        defects: [
          {
            criterion: "core.scale.cap",
            harm: "Unbounded scan",
            file: "src/db.ts",
            text: "SELECT * FROM items",
            slot: "a",
            confirmed: true,
            lineage: { firstSeenRunId: "2026-12-12T08-00-00-000Z" },
          },
        ],
        a: null,
        b: null,
      },
      {
        id: "core.structure.clean",
        area: "core",
        angle: "structure",
        question: "Zero lint errors?",
        hash: "h2",
        counted: true,
        grade: "A",
        previous: "A",
        trend: "carried",
        disputed: false,
        single: false,
        checks: {},
        measured: { value: 0, command: "bun run lint", max: { A: 0, B: 2, C: 5, D: 10, E: 20 } },
        failingClauses: [],
        quotesByClause: {},
        defects: [],
        a: null,
        b: null,
      },
    ],
    fixPackets: [],
  };
}

function sampleDetail(): RunDetail {
  const scoreboard = sampleScoreboard();
  const broadRead = BroadReadSchema.parse({
    headline: "Core is mostly clean except one unbounded query.",
    systemicRisks: [
      {
        id: "unbounded-reads",
        title: "Unbounded reads",
        severity: "high",
        areas: ["core"],
        summary: "Reads lack limits.",
        lineage: { firstSeenRunId: "2026-12-11T08-00-00-000Z" },
      },
    ],
    resolvedRisks: [
      {
        id: "old-risk",
        title: "Old risk",
        severity: "medium",
        areas: ["core"],
        firstSeenRunId: "2026-12-11T08-00-00-000Z",
        resolutionNote: "Fixed in commit abc1234",
      },
    ],
    cleanCuts: [
      {
        tag: "delete",
        what: "Unused script",
        replacement: "nothing",
        paths: ["scripts/old.ts"],
        estimatedLines: 120,
        estimatedDeps: 0,
        lineage: { firstSeenRunId: "2026-12-12T08-00-00-000Z" },
      },
    ],
  });
  return {
    runId: "2026-12-12T08-00-00-000Z",
    repo: "demo",
    scoreboard,
    staticDossier: null,
    graphSummary: null,
    broadRead,
    broadMeta: {
      carriedFromRunId: "2026-12-11T08-00-00-000Z",
      carriedFromSha: "old1234",
      freshCount: 1,
      totalCount: 2,
    },
    events: [],
  };
}

describe("Markdown reports, SVG badges, and single-scorer merge", () => {
  test("PublishConfigSchema applies safe defaults", () => {
    const cfg = PublishConfigSchema.parse({});
    expect(cfg).toEqual({
      mode: "off",
      dir: "docs/health",
      branch: "health-reports",
      push: false,
      badges: true,
    });
  });

  test("renderHealthBadges emits valid SVGs and renderReadmeBadgesBlock uses branch URLs", () => {
    const detail = sampleDetail();
    if (!detail.scoreboard) throw new Error("missing scoreboard");
    const badges = renderHealthBadges({
      runId: detail.runId,
      scoreboard: detail.scoreboard,
      broadRead: detail.broadRead,
    });
    expect(badges.health).toContain("1/2 passing · 50%");
    expect(badges.grades).toContain("1A · 1C");
    expect(badges.risks).toContain("1 high");
    expect(badges.cuts).toContain("-120 lines");
    expect(badges.audited).toContain("2026-12-12 · abc1234 · partial");
    for (const svg of Object.values(badges)) {
      expect(svg.startsWith("<svg ")).toBe(true);
      expect(svg.endsWith("</svg>")).toBe(true);
    }

    const snippet = renderReadmeBadgesBlock({
      dir: "docs/health",
      repoWebUrl: "https://github.com/org/demo",
      branch: "health-reports",
    });
    expect(snippet).toContain("https://github.com/org/demo/raw/health-reports/docs/health/badges/health.svg");
    expect(snippet).toContain(
      "https://github.com/org/demo/blob/health-reports/docs/health/README.md#cut-ledger",
    );
  });

  test("renderRunMarkdown and renderDashboardMarkdown include partial overlays, lineage links, and Mermaid chart", () => {
    const detail = sampleDetail();
    const runs: RunListEntry[] = [
      {
        runId: "2026-12-12T08-00-00-000Z",
        repo: "demo",
        at: "2026-12-12T08:00:00.000Z",
        sha: "abc1234567890",
        commitUrl: "https://github.com/org/demo/commit/abc1234567890",
        passing: 1,
        counted: 2,
        fixPacketCount: 0,
        areas: { core: { passing: 1, counted: 2, worst: "C" } },
        scoredScope: { areas: ["core"], angles: ["scale"] },
        nonAScope: { areas: ["core"], angles: ["scale"] },
      },
      {
        runId: "2026-12-11T08-00-00-000Z",
        repo: "demo",
        at: "2026-12-11T08:00:00.000Z",
        sha: "old1234567890",
        commitUrl: "https://github.com/org/demo/commit/old1234567890",
        passing: 0,
        counted: 2,
        fixPacketCount: 1,
        areas: { core: { passing: 0, counted: 2, worst: "D" } },
        scoredScope: { areas: ["core"], angles: ["scale", "structure"] },
        nonAScope: { areas: ["core"], angles: ["scale", "structure"] },
      },
    ];

    const runMd = renderRunMarkdown(detail, { runs, prevRunId: "2026-12-11T08-00-00-000Z" });
    expect(runMd).toContain("Partial (1/2 freshly scored, 1 carried)");
    expect(runMd).toContain("carried");
    expect(runMd).toContain("Since 2026-12-11 08:00");
    expect(runMd).toContain("./2026-12-11T08-00-00-000Z.md");
    expect(runMd).toContain("Fixed in this audit:");
    expect(runMd).toContain("https://github.com/org/demo/blob/abc1234567890/src/db.ts#L12");
    expect(runMd).toContain("Measured:");

    const dashMd = renderDashboardMarkdown(runs, detail, {});
    expect(dashMd).toContain("xychart-beta");
    expect(dashMd).toContain("badges/health.svg");
    expect(dashMd).toContain("| +1 |");
    expect(dashMd).toContain("runs/2026-12-12T08-00-00-000Z.md");
  });
});

describe("Single-scorer passing grade merge", () => {
  test("mergeCriterion preserves single-scorer passing grades with single: true instead of nullifying to ?", () => {
    const criterion: Criterion = {
      id: "core.modularity.clean",
      area: "core",
      angle: "modularity",
      question: "Clean modules?",
      labels: { A: "all", B: "most", C: "some", D: "few", E: "none" },
      checks: [
        { id: "c1", grade: "C", ask: "Rule C" },
        { id: "a1", grade: "A", ask: "Rule A" },
      ],
    };
    const res = mergeCriterion({
      criterion,
      staticAnswers: {},
      rawA: { id: criterion.id, checks: { c1: true, a1: true }, rows: [], why: "ok", fix: "" },
      rawB: { id: criterion.id, checks: { c1: true }, rows: [], why: "ok", fix: "" },
      rulings: {},
      previousGrade: null,
    });
    expect(res.record.grade).toBe("A");
    expect(res.record.single).toBe(true);
  });
});
