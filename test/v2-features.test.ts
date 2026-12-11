import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BroadReadSchema } from "../src/core/schemas";
import { suitabilityWarnings } from "../src/discovery/tiers";
import { evaluateStaticClauses, finalizeBroadRead } from "../src/engine/scoring";
import { compareScoreboards, type StoredScoreboard } from "../src/engine/store";
import { extractImportEdges } from "../src/graph/edges";
import { startUiServer } from "../src/server/index";
import {
  extractJsonFromText,
  parseBiomeFindings,
  parseFallowFindings,
  parseOxlintFindings,
} from "../src/static/parsers";
import { runStaticEngine } from "../src/static/tools";

describe("v2 static tool Zod parsers", () => {
  test("parseBiomeFindings converts byte offsets to accurate 1-based line numbers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "health-biome-"));
    try {
      await writeFile(join(dir, "sample.ts"), "line1\nline2\nconst bad = 1;\n");
      const raw = JSON.stringify({
        diagnostics: [
          {
            category: "lint/style/noVar",
            severity: "error",
            description: "avoid var",
            location: { path: { file: "sample.ts" }, span: [12, 17] },
          },
        ],
      });
      const findings = parseBiomeFindings(raw, dir);
      expect(findings).toHaveLength(1);
      expect(findings[0]?.line).toBe(3);
      expect(findings[0]?.tool).toBe("biome");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("parseFallowFindings and parseOxlintFindings validate with Zod and drop invalid JSON", () => {
    const fallow = parseFallowFindings(
      JSON.stringify({
        unused_files: [{ path: "src/dead.ts" }],
        unused_exports: [{ path: "src/a.ts", export_name: "foo", line: 10 }],
        boundary_violations: [{ from_path: "src/core/x.ts", to_path: "src/cli/y.ts", line: 2 }],
      }),
    );
    expect(fallow.map((f) => f.rule)).toEqual(["unused-file", "unused-export", "boundary-violation"]);

    const oxlint = parseOxlintFindings(
      JSON.stringify({
        diagnostics: [
          {
            code: "eslint-plugin-security(detect-eval)",
            severity: "error",
            message: "avoid eval",
            filename: "src/a.ts",
            labels: [{ span: { line: 7 } }],
          },
        ],
      }),
    );
    expect(oxlint[0]?.angle).toBe("security");
    expect(oxlint[0]?.line).toBe(7);
    expect(parseOxlintFindings("not json")).toEqual([]);
  });
});

describe("import edge extraction and LLM JSON parsing", () => {
  test("extractImportEdges resolves relative TS imports", async () => {
    const dir = await mkdtemp(join(tmpdir(), "health-edges-"));
    try {
      await writeFile(join(dir, "a.ts"), 'import { b } from "./b";\n');
      await writeFile(join(dir, "b.ts"), "export const b = 1;\n");
      const edges = await extractImportEdges(dir, ["a.ts", "b.ts"]);
      expect(edges).toEqual([{ from: "a.ts", to: "b.ts" }]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("extractJsonFromText strips markdown code fences", () => {
    const parsed = extractJsonFromText('Here is the result:\n```json\n{"ok":true,"n":2}\n```');
    expect(parsed).toEqual({ ok: true, n: 2 });
  });
});

describe("suitabilityWarnings, compareScoreboards, and UI HTTP server", () => {
  test("suitabilityWarnings flags same-provider scorers and fast-tier broad model", () => {
    const warnings = suitabilityWarnings({
      scorerA: {
        id: "claude-sonnet-4-6",
        provider: "anthropic",
        cli: "claude",
        tier: "middle",
        contextWindow: 1_000_000,
        defaultEffort: "medium",
        source: "fallback",
      },
      scorerB: {
        id: "claude-opus-4-6",
        provider: "anthropic",
        cli: "claude",
        tier: "top",
        contextWindow: 1_000_000,
        defaultEffort: "high",
        source: "fallback",
      },
      broad: {
        id: "gemini-2.5-flash",
        provider: "google",
        cli: "gemini",
        tier: "fast",
        contextWindow: 1_000_000,
        defaultEffort: "low",
        source: "fallback",
      },
    });
    expect(warnings.length).toBe(2);
  });

  test("compareScoreboards calculates passing delta and improved/regressed criteria", () => {
    const base: StoredScoreboard = {
      sha: "aaa1111",
      commitUrl: null,
      areas: {},
      fixPackets: [],
      criteria: [
        {
          id: "core-structure",
          area: "core",
          angle: "structure",
          question: "q",
          hash: "h",
          counted: true,
          grade: "C",
          previous: null,
          trend: "new",
          disputed: false,
          single: false,
          checks: {},
          failingClauses: [],
          quotesByClause: {},
          defects: [],
          a: null,
          b: null,
        },
      ],
    };
    const first = base.criteria[0];
    if (!first) throw new Error("missing criterion");
    const head: StoredScoreboard = {
      ...base,
      sha: "bbb2222",
      criteria: [{ ...first, grade: "A" }],
    };
    const cmp = compareScoreboards("r1", base, "r2", head);
    expect(cmp.passingDelta).toBe(1);
    expect(cmp.improved).toHaveLength(1);
    expect(cmp.regressed).toHaveLength(0);
  });
});

describe("UI HTTP server security and static clause evaluation", () => {
  test("startUiServer serves /api/runs and blocks foreign Origin or path traversal", async () => {
    const runsDir = await mkdtemp(join(tmpdir(), "health-srv-"));
    const server = startUiServer({ repo: process.cwd(), runsDir, port: 0 });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/api/runs`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { runs: unknown[]; activeRuns: unknown[] };
      expect(body.runs).toEqual([]);
      expect(body.activeRuns).toEqual([]);

      const csrf = await fetch(`http://127.0.0.1:${server.port}/api/runs`, {
        headers: { Origin: "https://evil.example" },
      });
      expect(csrf.status).toBe(403);

      const trav = await fetch(`http://127.0.0.1:${server.port}/api/runs/..%2Fetc/passwd`);
      expect(trav.status).toBe(400);
    } finally {
      server.stop(true);
      await rm(runsDir, { recursive: true, force: true });
    }
  });

  test("evaluateStaticClauses leaves skipped/failed tools unanswered instead of false-passing", () => {
    const map = {
      repo: "demo",
      exclude: [],
      hubs: [],
      inbox: [],
      areas: [{ key: "core", kinds: ["library"], scope: ["src/**"], owns: ["core"] }],
      criteria: [
        {
          id: "core-structure",
          area: "core",
          angle: "structure",
          question: "q",
          labels: { A: "a", B: "b", C: "c", D: "d", E: "e" },
          checks: [
            { id: "biome-clean", grade: "B" as const, ask: "biome", staticRule: "biome" },
            { id: "oxlint-clean", grade: "D" as const, ask: "oxlint", staticRule: "oxlint" },
          ],
        },
      ],
    };
    const dossier = {
      generatedAt: new Date().toISOString(),
      languages: ["typescript"],
      tools: [
        { tool: "biome", status: "done" as const, durationMs: 10, findingCount: 0 },
        {
          tool: "oxlint",
          status: "skipped" as const,
          durationMs: 0,
          findingCount: 0,
          reason: "not installed",
        },
      ],
      findings: [],
      markers: [],
    };
    const res = evaluateStaticClauses(map, dossier);
    expect(res["core-structure"]?.["biome-clean"]).toBe(true);
    expect(res["core-structure"]?.["oxlint-clean"]).toBeUndefined();
  });

  test("CLI exits non-zero on unknown model ID and UI bundle exists", async () => {
    const proc = Bun.spawn(
      ["bun", "run", "src/cli/index.ts", "audit", ".", "--scorer-a", "definitely-unknown-model-xyz"],
      { cwd: process.cwd(), stdout: "pipe", stderr: "pipe" },
    );
    const code = await proc.exited;
    const stderr = await new Response(proc.stderr).text();
    expect(code).not.toBe(0);
    expect(stderr.length).toBeGreaterThan(0);
    const build = Bun.spawn(["bun", "run", "ui:build"], {
      cwd: process.cwd(),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await build.exited).toBe(0);
  });
});

describe("Ponytail cut ledger and debt-marker harvester", () => {
  test("scanPonytailMarkers extracts 1-based lines and flags missing triggers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "health-ponytail-"));
    try {
      await writeFile(
        join(dir, "sample.txt"),
        "const a = 1;\n// ponytail: global lock, split when throughput > 1k/s\n// ponytail: quick hack\n",
      );
      const dossier = await runStaticEngine(dir, ["sample.txt"]);
      const markers = dossier.markers;
      expect(markers).toHaveLength(2);
      expect(markers[0]).toEqual({
        file: "sample.txt",
        line: 2,
        note: "global lock, split when throughput > 1k/s",
        hasTrigger: true,
      });
      expect(markers[1]?.line).toBe(3);
      expect(markers[1]?.hasTrigger).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("finalizeBroadRead ranks cuts biggest-first, computes netSavings, and parses legacy broad.json", () => {
    const legacy = BroadReadSchema.parse({ headline: "Old run" });
    expect(legacy.cleanCuts).toEqual([]);
    expect(legacy.needsOwnerDecision).toEqual([]);

    const finalized = finalizeBroadRead(
      BroadReadSchema.parse({
        headline: "Lean with two cuts",
        cleanCuts: [
          {
            tag: "stdlib",
            what: "hand-rolled escape",
            replacement: "Bun.escapeHTML",
            paths: ["a.ts"],
            estimatedLines: 18,
            estimatedDeps: 0,
          },
          {
            tag: "delete",
            what: "dead bench",
            replacement: "nothing",
            paths: ["b.ts"],
            estimatedLines: 200,
            estimatedDeps: -1,
          },
        ],
        needsOwnerDecision: [
          {
            tag: "yagni",
            what: "single backend interface",
            replacement: "inline",
            paths: ["c.ts"],
            estimatedLines: 30,
            estimatedDeps: 0,
            writtenDecision: "comment in c.ts",
          },
        ],
      }),
    );
    expect(finalized.cleanCuts[0]?.what).toBe("dead bench");
    expect(finalized.netSavings).toEqual({
      cleanLines: 218,
      cleanDeps: -1,
      withDecisionsLines: 248,
      withDecisionsDeps: -1,
    });
  });
});
