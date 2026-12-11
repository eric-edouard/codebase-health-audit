import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuditEvent } from "../src/core/events-schema";
import { summarizeRunEvents } from "../src/engine/status";
import { startUiServer } from "../src/server/index";
import { applyLiveEvent, computeLiveProgress, initialLiveState } from "../src/shared/live-progress";

describe("summarizeRunEvents (codebase-health status)", () => {
  test("tracks single-slot skeptic runs and single-chunk areas accurately", () => {
    const t0 = "2026-12-12T05:00:00.000Z";
    const t1 = "2026-12-12T05:01:00.000Z";
    const events: AuditEvent[] = [
      {
        type: "run.started",
        at: t0,
        runId: "r1",
        repo: "demo",
        sha: "abc1234",
        commitUrl: null,
        areas: ["core", "ui"],
        models: { scorerA: "claude-sonnet-5-5", scorerB: "gpt-6.1-sol", broad: null },
      },
      {
        type: "area.split",
        at: t0,
        area: "core",
        totalTokens: 12_000,
        chunks: [{ id: "core", fileCount: 4, tokens: 12_000 }],
      },
      {
        type: "area.split",
        at: t0,
        area: "ui",
        totalTokens: 15_000,
        chunks: [{ id: "ui", fileCount: 5, tokens: 15_000 }],
      },
      {
        type: "phase.changed",
        at: t0,
        phase: "scoring",
        detail: "Skeptic-only re-check",
        activeSlots: ["b"],
        expectedScorerCalls: 2,
      },
      { type: "scorer.started", at: t0, key: "core:b", area: "core", slot: "b", model: "gpt-6.1-sol" },
      { type: "scorer.done", at: t1, key: "core:b", area: "core", slot: "b", ok: true, durationMs: 12_000 },
      { type: "scorer.started", at: t1, key: "ui:b", area: "ui", slot: "b", model: "gpt-6.1-sol" },
    ];
    const summary = summarizeRunEvents(events, "demo", "r1", Date.parse(t1) + 5_000);
    expect(summary.state).toBe("running");
    expect(summary.areasDone).toBe(1);
    expect(summary.areasTotal).toBe(2);
    expect(summary.scorerCalls).toEqual({ ok: 1, failed: 0, running: 1, expected: 2 });

    let live = initialLiveState();
    for (const ev of events) live = applyLiveEvent(live, ev);
    const prog = computeLiveProgress(live);
    expect(live.activeSlots).toEqual(["b"]);
    expect(live.chunksByArea).toEqual({ core: 1, ui: 1 });
    expect(prog.doneAreas).toBe(1);
    expect(prog.expectedScorers).toBe(2);
    expect(prog.okScorers).toBe(1);
  });

  test("marks stalled runs when no event arrives for >15m and counts auto-mapped areas from cells", () => {
    const t0 = "2026-12-12T05:00:00.000Z";
    const events: AuditEvent[] = [
      {
        type: "run.started",
        at: t0,
        runId: "r2",
        repo: "auto",
        sha: "def5678",
        commitUrl: null,
        areas: ["repo"],
      },
      {
        type: "cell.state",
        at: t0,
        area: "api",
        angle: "structure",
        criterionId: "api.s",
        state: "settled",
        grade: "A",
      },
      { type: "cell.state", at: t0, area: "web", angle: "gating", criterionId: "web.g", state: "queued" },
    ];
    const summary = summarizeRunEvents(events, "auto", "r2", Date.parse(t0) + 20 * 60_000);
    expect(summary.state).toBe("stalled");
    expect(summary.areasTotal).toBe(2);
    expect(summary.areasDone).toBe(1);
  });
});

describe("Graphify opt-in server routes", () => {
  test("GET /api/graphify/status reports availability and /api/graphify/view enforces sandbox CSP", async () => {
    const dir = await mkdtemp(join(tmpdir(), "health-graphify-"));
    const repoDir = join(dir, "sample-repo");
    const runsDir = join(dir, "runs");
    await mkdir(repoDir, { recursive: true });
    await mkdir(join(runsDir, "sample-repo", "graphify"), { recursive: true });
    await writeFile(
      join(runsDir, "sample-repo", "graphify", "graph.html"),
      "<html><body>graph</body></html>",
    );

    const server = startUiServer({ repo: repoDir, runsDir, port: 0 });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const statusRes = await fetch(`${base}/api/graphify/status`);
      expect(statusRes.status).toBe(200);
      const statusBody = (await statusRes.json()) as { available: boolean };
      expect(typeof statusBody.available).toBe("boolean");

      const viewRes = await fetch(`${base}/api/graphify/view`);
      expect(viewRes.status).toBe(200);
      expect(viewRes.headers.get("content-security-policy")).toBe("sandbox allow-scripts");
      expect(await viewRes.text()).toContain("graph");
    } finally {
      server.stop(true);
      await rm(dir, { recursive: true, force: true });
    }
  });
});
