import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { BroadReadSchema } from "../src/core/broad-schema";
import { isPassing, needsRecheck } from "../src/core/grades";
import { mergeCriterion } from "../src/core/merge";
import { MapSchema, RawScoreSchema } from "../src/core/schemas";
import type { StoredScoreboard } from "../src/core/scoreboard-schema";
import { summarizeRunUsage } from "../src/core/usage";
import { probeClaudeModels, probeCodexModels } from "../src/discovery/probes-cache";
import { EventLog } from "../src/engine/events";
import { runAuditPipeline } from "../src/engine/pipeline";
import { carryForwardUntouched, emitProvisionalCellEvents } from "../src/engine/pipeline-settle";
import { resolveEffectiveChunkBudget, validateChunkPreflight } from "../src/engine/scoring";
import { evaluateMeasuredCriteria, evaluateStaticClauses } from "../src/engine/static-clauses";
import { compareScoreboards, resolveLatestRunId } from "../src/engine/store";
import { ensureWorkspaceArea } from "../src/engine/workspace-area";
import { extractImportEdges } from "../src/graph/edges";
import { parseCliEnvelope } from "../src/llm/envelope";
import { startUiServer } from "../src/server/index";
import { suitabilityWarnings } from "../src/shared/policy";
import { runCommand } from "../src/static/exec";
import {
  extractJsonFromText,
  parseBiomeFindings,
  parseFallowFindings,
  parseOxlintFindings,
} from "../src/static/parsers";
import {
  parseFallowDupesFindings,
  parseRuffFindings,
  parseSwiftLintFindings,
} from "../src/static/parsers-extra";
import { runStaticEngine } from "../src/static/tools";
import { runWorkspaceStaticChecks } from "../src/static/workspace";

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
      expect(edges).toEqual([{ from: "a.ts", to: "b.ts", line: 1, kind: "runtime", test: false }]);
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
    const warnings = suitabilityWarnings(
      { cli: "claude", tier: "middle" },
      { cli: "claude", tier: "top" },
      { tier: "fast" },
    );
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
    for (const mutation of [
      { hash: "different" },
      { single: true },
      { stale: true },
      { trend: "carried" as const },
      { grade: null },
    ]) {
      const changed = compareScoreboards("r1", base, "r2", {
        ...head,
        criteria: [{ ...first, ...mutation }],
      });
      expect(changed.comparable).toBe(0);
      expect(changed.unchanged).toBe(0);
      expect(changed.passingDelta).toBe(0);
    }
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
    expect(res["core-structure"]?.["oxlint-clean"]).toBeNull();
  });

  test("CLI exits non-zero on unknown model ID and UI bundle exists", async () => {
    const res = await runCommand(
      [
        process.execPath,
        "run",
        "src/cli/index.ts",
        "audit",
        ".",
        "--scorer-a",
        "definitely-unknown-model-xyz",
      ],
      { cwd: process.cwd(), env: { PATH: "" }, timeoutMs: 15_000 },
    );
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toContain("definitely-unknown-model-xyz");
    const build = await runCommand(["bun", "run", "ui:build"], { cwd: process.cwd(), timeoutMs: 30_000 });
    expect(build.exitCode).toBe(0);
  }, 50_000);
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

    const finalized = BroadReadSchema.parse({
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
    });
    expect(finalized.cleanCuts[0]?.what).toBe("dead bench");
    expect(finalized.netSavings).toEqual({
      cleanLines: 218,
      cleanDeps: -1,
      withDecisionsLines: 248,
      withDecisionsDeps: -1,
    });
  });
});

describe("Audit rigor: A+B enforcement, workspace gating, and duplicate-type scan", () => {
  test("MapSchema rejects criteria missing an A or B check and mergeCriterion counts simplicity", () => {
    const missingA = MapSchema.safeParse({
      repo: "demo",
      areas: [{ key: "core", scope: ["src/**"] }],
      criteria: [
        {
          id: "core-structure",
          area: "core",
          angle: "structure",
          question: "Clean?",
          labels: { A: "A", B: "B", C: "C", D: "D", E: "E" },
          checks: [
            { id: "d1", grade: "D", ask: "d" },
            { id: "c1", grade: "C", ask: "c" },
            { id: "b1", grade: "B", ask: "b" },
          ],
        },
      ],
    });
    expect(missingA.success).toBe(false);

    const simp = mergeCriterion({
      criterion: {
        id: "core-simplicity",
        area: "core",
        angle: "simplicity",
        question: "Lean?",
        labels: { A: "A", B: "B", C: "C", D: "D", E: "E" },
        checks: [
          { id: "d1", grade: "D", ask: "d" },
          { id: "b1", grade: "B", ask: "b" },
          { id: "a1", grade: "A", ask: "a" },
        ],
      },
      staticAnswers: { d1: true, b1: true, a1: true },
      rawA: null,
      rawB: null,
      rulings: {},
      previousGrade: null,
    });
    expect(simp.record.counted).toBe(true);
  });

  test("runWorkspaceStaticChecks catches uncovered UI root, missing hooks, and mirrored non-exported types", async () => {
    const dir = await mkdtemp(join(tmpdir(), "health-workspace-"));
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await mkdir(join(dir, "ui/src"), { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ scripts: { check: "biome check src && tsc --noEmit" } }),
      );
      await writeFile(join(dir, "tsconfig.json"), JSON.stringify({ include: ["src/**/*"] }));
      await writeFile(
        join(dir, "src/store.ts"),
        "interface RunListEntry { id: string; }\nexport const x = 1;\n",
      );
      await writeFile(join(dir, "ui/src/types.ts"), "export interface RunListEntry { id: string; }\n");

      const findings = await runWorkspaceStaticChecks(dir, [
        "package.json",
        "tsconfig.json",
        "src/store.ts",
        "ui/src/types.ts",
      ]);
      expect(findings.some((f) => f.rule === "gating-coverage" && f.message.includes("ui/src"))).toBe(true);
      expect(findings.some((f) => f.rule === "gating-coverage" && f.message.includes('"src"'))).toBe(false);
      expect(findings.some((f) => f.rule === "gating-enforcement")).toBe(true);
      expect(findings.some((f) => f.rule === "duplicate-type" && f.message.includes("RunListEntry"))).toBe(
        true,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("parseFallowDupesFindings parses clone groups and ensureWorkspaceArea injects valid workspace row", () => {
    const dupes = parseFallowDupesFindings(
      JSON.stringify({
        clone_groups: [
          {
            instances: [
              { file: "src/a.ts", start_line: 10 },
              { file: "ui/src/b.ts", start_line: 20 },
            ],
          },
        ],
      }),
    );
    expect(dupes).toHaveLength(2);
    expect(dupes[0]?.rule).toBe("duplicate");

    const map = ensureWorkspaceArea({
      repo: "demo",
      exclude: [],
      hubs: [],
      inbox: [],
      areas: [{ key: "core", kinds: ["library"], scope: ["src/**"] }],
      criteria: [],
    });
    expect(map.areas[0]?.key).toBe("workspace");
    expect(MapSchema.safeParse(map).success).toBe(true);
  });
});

describe("Ruff and SwiftLint parsers", () => {
  test("parseRuffFindings and parseSwiftLintFindings parse valid JSON and ignore malformed output", () => {
    const ruff = parseRuffFindings(
      JSON.stringify([{ code: "F401", filename: "app.py", message: "unused import", location: { row: 3 } }]),
    );
    expect(ruff).toHaveLength(1);
    expect(ruff[0]?.rule).toBe("F401");
    expect(parseRuffFindings("not json")).toEqual([]);

    const swift = parseSwiftLintFindings(
      JSON.stringify([
        { rule_id: "line_length", file: "App.swift", line: 12, severity: "Error", reason: "too long" },
      ]),
    );
    expect(swift).toHaveLength(1);
    expect(swift[0]?.severity).toBe("error");
    expect(parseSwiftLintFindings("{}")).toEqual([]);
  });
});

describe("Deterministic architecture & a11y gates", () => {
  test("MapSchema rejects path-traversal slugs and duplicate check ids; RawScoreSchema requires evidence on problem rows", () => {
    expect(MapSchema.safeParse({ repo: "../evil", areas: [], criteria: [] }).success).toBe(false);
    expect(
      MapSchema.safeParse({
        repo: "ok",
        areas: [{ key: "core", scope: ["src/**"] }],
        criteria: [
          {
            id: "core-a",
            area: "core",
            angle: "structure",
            question: "q",
            labels: { A: "A", B: "B", C: "C", D: "D", E: "E" },
            checks: [
              { id: "dup", grade: "B", ask: "b" },
              { id: "dup", grade: "A", ask: "a" },
              { id: "d1", grade: "D", ask: "d" },
            ],
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      RawScoreSchema.safeParse({
        area: "core",
        grades: [
          { id: "c1", checks: { a: false }, rows: [{ file: "a.ts", verdict: "problem" }], why: "bad" },
        ],
      }).success,
    ).toBe(false);
  });

  test("shared passing and recheck rules cover single-source and stale grades", async () => {
    expect([isPassing("A"), isPassing("B"), isPassing("C"), isPassing(null)]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(needsRecheck({ grade: "A" })).toBe(false);
    for (const row of [
      { grade: "A", single: true },
      { grade: "A", stale: true },
      { grade: null },
      { grade: "B" },
    ] as const)
      expect(needsRecheck(row)).toBe(true);
    const files = ["src/**/*.ts", "ui/src/**/*.tsx", "ui/src/**/*.ts"].flatMap((pattern) => [
      ...new Bun.Glob(pattern).scanSync(process.cwd()),
    ]);
    expect(files).toContain("src/core/grades.ts");
    expect(files).toContain("ui/src/components/CellModal.tsx");
    for (const file of files) {
      const content = await Bun.file(file).text();
      if (file !== "src/core/grades.ts") expect(content).not.toMatch(/grade === "A" \|\| .*grade === "B"/);
      expect(content).not.toMatch(/single-source letter/i);
    }
  });
  test("runAuditPipeline emits run.failed on bad ref and UI components forbid bare outline-none", async () => {
    const tmpRuns = await mkdtemp(join(tmpdir(), "health-fail-"));
    try {
      await expect(
        runAuditPipeline({
          repo: process.cwd(),
          ref: "nonexistent-ref-xyz-000",
          runsDir: tmpRuns,
          runId: "fail-test",
          staticOnly: true,
        }),
      ).rejects.toThrow();
      const evs = await new EventLog(
        join(tmpRuns, basename(process.cwd()), "fail-test", "events.jsonl"),
      ).readAll();
      expect(evs.some((e) => e.type === "run.failed")).toBe(true);
    } finally {
      await rm(tmpRuns, { recursive: true, force: true });
    }

    const glob = new Bun.Glob("ui/src/**/*.tsx");
    for await (const file of glob.scan(process.cwd())) {
      const content = await Bun.file(file).text();
      expect(/(?<!focus-visible:)outline-none/.test(content)).toBe(false);
    }
  });

  test("static-only self-audit runs cleanly on this repository with zero static findings", async () => {
    const tmpRuns = await mkdtemp(join(tmpdir(), "health-dogfood-"));
    try {
      const map = MapSchema.parse(await Bun.file(join(process.cwd(), "docs/health/map.json")).json());
      const out = await runAuditPipeline({
        repo: process.cwd(),
        runsDir: tmpRuns,
        runId: "dogfood-static",
        staticOnly: true,
        map,
      });
      expect(out.staticDossier.findings).toEqual([]);
      expect(out.staticDossier.tools.every((t) => t.status !== "failed")).toBe(true);
    } finally {
      await rm(tmpRuns, { recursive: true, force: true });
    }
  }, 15_000);
});

describe("Token usage, CLI envelopes, probes, and EventLog resilience", () => {
  test("parseCliEnvelope extracts Claude JSON, Codex JSONL, and plain-text fallback usage", () => {
    const claudeOut = JSON.stringify({
      result: '{"ok":true}',
      total_cost_usd: 0.123,
      usage: {
        input_tokens: 100,
        cache_read_input_tokens: 5000,
        cache_creation_input_tokens: 2000,
        output_tokens: 45,
      },
    });
    const claude = parseCliEnvelope("claude", claudeOut, "prompt", "claude-sonnet-5-5");
    expect(claude.text).toBe('{"ok":true}');
    expect(claude.usage.costUsd).toBe(0.123);
    expect(claude.usage.cachedInputTokens).toBe(5000);
    expect(claude.usage.cacheWriteTokens).toBe(2000);
    expect(claude.usage.estimated).toBe(false);

    const codexOut = [
      JSON.stringify({ type: "thread.started", thread_id: "t1" }),
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: '{"ok":true}' } }),
      JSON.stringify({
        type: "turn.completed",
        usage: { input_tokens: 10_000, cached_input_tokens: 6_000, output_tokens: 200 },
      }),
    ].join("\n");
    const codex = parseCliEnvelope("codex", codexOut, "prompt", "gpt-6.1-sol");
    expect(codex.text).toBe('{"ok":true}');
    expect(codex.usage.inputTokens).toBe(4_000);
    expect(codex.usage.cachedInputTokens).toBe(6_000);
    expect(codex.usage.outputTokens).toBe(200);
    expect(codex.usage.costUsd).toBeGreaterThan(0);
    expect(codex.usage.estimated).toBe(true);

    const summary = summarizeRunUsage([
      { model: "claude-sonnet-5-5", usage: claude.usage },
      { model: "gpt-6.1-sol", usage: codex.usage },
    ]);
    expect(summary?.total.outputTokens).toBe(245);
    expect(Object.keys(summary?.byModel ?? {})).toHaveLength(2);

    const fallback = parseCliEnvelope("gemini", "plain text reply", "hello world", "gemini-3-pro");
    expect(fallback.text).toBe("plain text reply");
    expect(fallback.usage.estimated).toBe(true);

    const gemini = parseCliEnvelope(
      "gemini",
      JSON.stringify({ response: '{"ok":true}' }),
      "p",
      "gemini-3-pro",
    );
    expect(gemini.text).toBe('{"ok":true}');
  });

  test("probeCodexModels infers tiers, filters non-code models, and EventLog skips corrupt lines", async () => {
    const dir = await mkdtemp(join(tmpdir(), "health-ev-"));
    try {
      await writeFile(
        join(dir, "models_cache.json"),
        JSON.stringify({
          models: [
            { slug: "claude-opus-5-5", visibility: "list" },
            { slug: "gpt-6.1-sol", visibility: "list" },
            { slug: "gpt-5-mini", visibility: "list" },
            { slug: "gpt-6.3-astra", visibility: "list", context_window: 400_000 },
            { slug: "grok-imagine-video", visibility: "list" },
          ],
        }),
      );
      const models = await probeCodexModels(dir, "openai");
      expect(models).toMatchObject([
        { id: "claude-opus-5-5", tier: "top" },
        { id: "gpt-6.1-sol", tier: "middle" },
        { id: "gpt-5-mini", tier: "fast" },
        { id: "gpt-6.3-astra", tier: "top", defaultEffort: "medium", contextWindow: 400_000 },
      ]);
      expect(suitabilityWarnings(null, null, models[3])).toEqual([]);

      await writeFile(join(dir, "models_cache.json"), "{broken json");
      await writeFile(join(dir, "config.toml"), 'model = "gpt-6.1-sol"\n');
      expect((await probeCodexModels(dir, "openai")).map((m) => m.id)).toEqual(["gpt-6.1-sol"]);

      await mkdir(join(dir, "cache/model-catalog"), { recursive: true });
      await writeFile(join(dir, "cache/model-catalog/bad.json"), "{not json");
      await writeFile(join(dir, "settings.json"), JSON.stringify({ model: "claude-sonnet-5-5" }));
      expect((await probeClaudeModels(dir, "anthropic", "p")).map((m) => m.id)).toEqual([
        "p::claude-sonnet-5-5",
      ]);

      const logPath = join(dir, "events.jsonl");
      const log = new EventLog(logPath);
      log.emit({ type: "run.failed", at: new Date().toISOString(), error: "boom" });
      await writeFile(logPath, `${await Bun.file(logPath).text()}not-valid-json\n{"type":"bogus"}\n`);
      const events = await log.readAll();
      expect(events).toHaveLength(1);
      expect(events[0]?.type).toBe("run.failed");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Partial-run carry-forward", () => {
  test("carryForwardUntouched keeps hash-matched untouched criteria and drops changed or removed ones", async () => {
    const dir = await mkdtemp(join(tmpdir(), "health-carry-"));
    try {
      const map = MapSchema.parse(await Bun.file(join(process.cwd(), "docs/health/map.json")).json());
      const first = map.criteria[0];
      const second = map.criteria[1];
      if (!first || !second) throw new Error("expected criteria");
      const prevRunDir = join(dir, map.repo, "2026-01-01T00-00-00-000Z");
      await mkdir(prevRunDir, { recursive: true });
      const { criterionHash } = await import("../src/core/ladder");
      await writeFile(
        join(prevRunDir, "scoreboard.json"),
        JSON.stringify({
          sha: "abc1234",
          commitUrl: null,
          areas: {},
          fixPackets: [],
          criteria: [
            {
              id: first.id,
              area: first.area,
              angle: first.angle,
              question: first.question,
              hash: criterionHash(first),
              counted: true,
              grade: "A",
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
            {
              id: second.id,
              area: second.area,
              angle: second.angle,
              question: second.question,
              hash: "stale-hash",
              counted: true,
              grade: "B",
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
        }),
      );
      const out = await carryForwardUntouched([], dir, map.repo, "2026-01-02T00-00-00-000Z", true, map);
      expect(out.map((c) => [c.id, c.trend])).toEqual([[first.id, "carried"]]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Preflight chunk sizing, resilient grades, and measured criteria", () => {
  test("dynamic chunk budget scales to model capacity and pre-flight rejects oversized prompts", () => {
    const millionClaude = {
      model: {
        id: "claude-1m",
        provider: "anthropic",
        cli: "claude" as const,
        tier: "top" as const,
        contextWindow: 1_000_000,
        defaultEffort: "high" as const,
        source: "cli" as const,
      },
      effort: "high" as const,
    };
    const codexModel = {
      model: {
        id: "gpt-6.1-sol",
        provider: "openai",
        cli: "codex" as const,
        tier: "middle" as const,
        contextWindow: 272_000,
        defaultEffort: "medium" as const,
        source: "cli" as const,
      },
      effort: "medium" as const,
    };
    expect(resolveEffectiveChunkBudget([millionClaude, millionClaude])).toBe(750_000);
    expect(resolveEffectiveChunkBudget([millionClaude, codexModel])).toBe(204_000);
    expect(resolveEffectiveChunkBudget([millionClaude, codexModel], 300_000)).toBe(300_000);

    const oversized = validateChunkPreflight(
      [
        {
          area: "core",
          chunkId: "core#1",
          fileCount: 10,
          tokens: 270_000,
          prompt: "x".repeat(1_050_000),
          criteria: [],
        },
      ],
      [codexModel],
    );
    expect(oversized).toContain("core#1");
    expect(oversized).toContain("1,048,576");
    expect(
      validateChunkPreflight(
        [
          {
            area: "core",
            chunkId: "core#1",
            fileCount: 10,
            tokens: 100_000,
            prompt: "x".repeat(400_000),
            criteria: [],
          },
        ],
        [codexModel],
      ),
    ).toBeNull();
  });
});

describe("Resilient grades and measured criteria", () => {
  test("RawScoreSchema accepts empty checks and preserves valid grades when one grade is malformed", () => {
    const parsed = RawScoreSchema.safeParse({
      area: "capture",
      grades: [
        { id: "c-empty", checks: {}, rows: [], why: "no applicable files in chunk" },
        {
          id: "c-bad",
          checks: { a: false },
          rows: [{ file: "a.ts", verdict: "problem" }],
          why: "missing quote",
        },
        { id: "c-good", checks: { a: true }, rows: [], why: "all clear" },
      ],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.grades.map((g) => g.id)).toEqual(["c-empty", "c-good"]);
    }
  });

  test("evaluateMeasuredCriteria grades measured-only criteria deterministically", async () => {
    const map = MapSchema.parse({
      repo: "measured-demo",
      areas: [{ key: "core", scope: ["src/**"] }],
      criteria: [
        {
          id: "core.size-cap",
          area: "core",
          angle: "structure",
          question: "Count violations",
          labels: { A: "0", B: "1-2", C: "3-5", D: "6-10", E: ">10" },
          measured: { command: "echo 2", max: { A: 0, B: 2, C: 5, D: 10, E: 20 } },
        },
      ],
    });
    const { outcomes } = await evaluateMeasuredCriteria(map, process.cwd());
    expect(outcomes["core.size-cap"]).toEqual({
      grade: "B",
      measured: { value: 2, command: "echo 2", max: { A: 0, B: 2, C: 5, D: 10, E: 20 } },
    });
    const crit = map.criteria[0];
    if (!crit) throw new Error("missing criterion");
    const merged = mergeCriterion({
      criterion: crit,
      staticAnswers: {},
      measuredOutcome: outcomes["core.size-cap"],
      rawA: null,
      rawB: null,
      rulings: {},
      previousGrade: null,
    });
    expect(merged.record.grade).toBe("B");
    expect(merged.record.measured?.value).toBe(2);
    expect(merged.record.single).toBe(false);
  });

  test("resolveLatestRunId resolves the latest stream alias to the newest events.jsonl", async () => {
    const dir = await mkdtemp(join(tmpdir(), "health-latest-"));
    try {
      await mkdir(join(dir, "life/2026-12-11T10-00-00-000Z"), { recursive: true });
      await writeFile(join(dir, "life/2026-12-11T10-00-00-000Z/events.jsonl"), "");
      await mkdir(join(dir, "life/2026-12-11T22-00-00-000Z"), { recursive: true });
      await writeFile(join(dir, "life/2026-12-11T22-00-00-000Z/events.jsonl"), "");

      expect(await resolveLatestRunId(dir, "life")).toBe("2026-12-11T22-00-00-000Z");
      expect(await resolveLatestRunId(dir, "missing")).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Provisional live cell states", () => {
  test("emitProvisionalCellEvents emits provisional grade & clauses and skips measured-only criteria", async () => {
    const dir = await mkdtemp(join(tmpdir(), "health-prov-"));
    try {
      const log = new EventLog(join(dir, "events.jsonl"));
      const map = MapSchema.parse({
        repo: "prov-demo",
        areas: [{ key: "core", scope: ["src/**"] }],
        criteria: [
          {
            id: "core.measured",
            area: "core",
            angle: "structure",
            question: "Measured",
            labels: { A: "0", B: "1", C: "2", D: "3", E: "4" },
            measured: { command: "echo 0", max: { A: 0 } },
          },
          {
            id: "core.llm",
            area: "core",
            angle: "modularity",
            question: "Clean modules?",
            labels: { A: "clean", B: "good", C: "ok", D: "weak", E: "broken" },
            checks: [
              { id: "c-c", grade: "C", ask: "Clear boundaries" },
              { id: "c-b", grade: "B", ask: "No cycles" },
              { id: "c-a", grade: "A", ask: "Tiny surface" },
            ],
          },
        ],
      });
      const slotA = {
        byCriterion: new Map([
          [
            "core.llm",
            {
              id: "core.llm",
              checks: { "c-c": true, "c-b": true, "c-a": true },
              rows: [],
              why: "ok",
              fix: "",
            },
          ],
        ]),
        defects: [],
        cuts: [],
      };
      const slotB = { byCriterion: new Map(), defects: [], cuts: [] };
      emitProvisionalCellEvents(map.criteria, {}, slotA, slotB, "a", "claude-sonnet-5-5", log);
      const emitted = await log.readAll();
      expect(emitted).toHaveLength(1);
      const first = emitted[0];
      expect(first?.type).toBe("cell.state");
      if (first?.type === "cell.state") {
        expect(first.criterionId).toBe("core.llm");
        expect(first.provisionalGrade).toBe("A");
        expect(first.clauses?.map((c) => c.status)).toEqual(["pass", "pass", "pass"]);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
