import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DiscoveredModel } from "../src/discovery/providers";
import { recommendModels, resolveRunModels } from "../src/discovery/tiers";
import { EventLog } from "../src/engine/events";
import { filterSourceFiles, resolveCommitUrl } from "../src/git/snapshot";
import { summarizeGraph } from "../src/graph/digest";
import { splitAreaIntoChunks } from "../src/graph/splitter";
import { packForceFedPrompt } from "../src/llm/prompt-packer";
import { runCommand, runPool } from "../src/static/exec";
import { detectLanguages } from "../src/static/parsers";

describe("git/snapshot helpers", () => {
  test("command redaction keeps desk and ask paths but masks keys on both streams", async () => {
    const paths = "src/desk-bounded-reads.test.ts\nprompts/ask-account-page.v2.md";
    const key = `sk-${"x".repeat(20)}`;
    const known = `embedded${key}`;
    const input = `${paths}\n${key} _${key} ${known}`;
    const result = await runCommand(
      [process.execPath, "-e", "console.log(process.argv[1]); console.error(process.argv[1])", input],
      {
        env: { TEST_SECRET: known },
      },
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(`${paths}\n[REDACTED] _[REDACTED] [REDACTED]\n`);
    expect(result.stderr).toBe(result.stdout);
  });

  test("excludes binary, vendored, and lock assets while keeping source files", () => {
    const kept = filterSourceFiles([
      "src/app.ts",
      "apps/voice-server/src/plotly-4.0.0.min.js",
      "models/silero-vad.onnx",
      "weights/weight.bin",
      "fixtures/vad.wav",
      "bun.lock",
      "uv.lock",
      "Sources/App.swift",
    ]);
    expect(kept).toEqual(["src/app.ts", "Sources/App.swift"]);
  });

  test("resolves 1-click commit URL for this repository", async () => {
    const url = await resolveCommitUrl(process.cwd(), "abc1234");
    expect(url).toContain("/commit/abc1234");
  });
});

describe("graph/digest & splitter", () => {
  test("detects Tarjan SCC import cycles, two-way area pairs, and caller blast radius", () => {
    const edges = [
      { from: "a/x.ts", to: "b/y.ts" },
      { from: "b/y.ts", to: "a/x.ts" },
      { from: "c/z.ts", to: "a/x.ts" },
    ];
    const summary = summarizeGraph(edges, (f) => f.split("/")[0] ?? null);
    expect(summary.cycles).toEqual([["a/x.ts", "b/y.ts"]]);
    expect(summary.twoWayAreaPairs).toHaveLength(1);
    expect(summary.callersByFile["a/x.ts"]).toEqual(["b/y.ts", "c/z.ts"]);
  });

  test("splits oversized areas into coherent <=maxTokens chunks keeping connected files together", () => {
    const files = [
      { path: "memory/a.ts", tokens: 120_000 },
      { path: "memory/b.ts", tokens: 120_000 },
      { path: "memory/c.ts", tokens: 200_000 },
    ];
    const edges = [{ from: "memory/a.ts", to: "memory/b.ts" }];
    const chunks = splitAreaIntoChunks("memory", files, edges, 300_000);
    expect(chunks).toHaveLength(2);
    expect(chunks.some((c) => c.files.includes("memory/a.ts") && c.files.includes("memory/b.ts"))).toBe(true);
  });
});

describe("discovery/tiers & exact-match validation", () => {
  const models: DiscoveredModel[] = [
    {
      id: "claude-opus-4-6",
      provider: "anthropic",
      cli: "claude",
      tier: "top",
      contextWindow: 1_000_000,
      defaultEffort: "high",
      source: "fallback",
    },
    {
      id: "claude-sonnet-4-6",
      provider: "anthropic",
      cli: "claude",
      tier: "middle",
      contextWindow: 1_000_000,
      defaultEffort: "medium",
      source: "fallback",
    },
    {
      id: "gpt-5.4",
      provider: "openai",
      cli: "codex",
      tier: "middle",
      contextWindow: 400_000,
      defaultEffort: "medium",
      source: "fallback",
    },
  ];

  test("rejects nonexistent model IDs via resolveRunModels", async () => {
    await expect(resolveRunModels({ scorerA: "nonexistent-model-xyz" })).rejects.toThrow(
      /not found on this machine\. Discovered:/,
    );
  }, 20_000);

  test("recommends cross-provider middle-tier scorers and top-tier broad model", () => {
    const rec = recommendModels(models);
    expect(rec?.scorerA.model.provider).not.toBe(rec?.scorerB.model.provider);
    expect(rec?.broad?.model.id).toBe("claude-opus-4-6");
  });
});

describe("static/exec, static/tools, prompt-packer & events", () => {
  test("detects languages and runs bounded parallel pool", async () => {
    expect(detectLanguages(["a.ts", "b.swift", "c.py"])).toEqual(["python", "swift", "typescript"]);
    const out = await runPool([1, 2, 3, 4], 2, async (n) => n * 10);
    expect(out).toEqual([10, 20, 30, 40]);
  });

  test("packs force-fed prompts and persists validated events.jsonl", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cha-test-"));
    try {
      await writeFile(join(dir, "a.ts"), "export const answer = 42;\n");
      const packed = await packForceFedPrompt({
        repoDir: dir,
        chunkId: "core#1",
        files: ["a.ts"],
        criteria: [],
        staticFindings: [
          {
            tool: "biome",
            rule: "lint",
            angle: "structure",
            file: "a.ts",
            line: 1,
            severity: "warning",
            message: "sample",
          },
        ],
      });
      expect(packed.fileCount).toBe(1);
      expect(packed.prompt).toContain("export const answer = 42;");
      expect(packed.prompt).toContain("Static Engine Findings");

      const log = new EventLog(join(dir, "events.jsonl"));
      await log.emit({
        type: "run.started",
        at: new Date().toISOString(),
        runId: "r1",
        repo: "demo",
        sha: "abc",
        commitUrl: null,
        areas: ["core"],
      });
      const events = await log.readAll();
      expect(events).toHaveLength(1);
      expect(events[0]?.type).toBe("run.started");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
