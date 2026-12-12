import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { auditCoverage } from "../src/core/coverage";
import { initialLiveState } from "../src/shared/live-progress";
import type { RunDetail } from "../src/shared/types";
import { coverage, missingReason } from "../ui/src/components/coverage";
import { followRun } from "../ui/src/components/liveStream";
import { scopeSummary } from "../ui/src/components/scope";

test("scope counts intersections without blocking auto-map", () => {
  const map = {
    hasMap: true,
    criteria: [
      { area: "app", angle: "ui", implicitModes: 2 },
      { area: "app", angle: "ui", excluded: true },
      { area: "db", angle: "data" },
    ],
  };
  expect(scopeSummary(map, ["app"], ["ui"])).toEqual({ count: 1, implicit: 2, excluded: 1 });
  expect(scopeSummary(map, ["app"], ["data"])?.count).toBe(0);
  expect(scopeSummary(map, [], ["ui"])?.count).toBe(0);
  expect(scopeSummary({ hasMap: false }, [], [])).toBeUndefined();
});

test("completion with missing assessments, unruled claims and failed slots remains incomplete", () => {
  const missing = {
    grade: null,
    checks: { guard: null },
    a: { answers: { guard: false } },
    b: { answers: { guard: true } },
  };
  const detail = {
    scoreboard: { criteria: [missing, { grade: "A" }], models: { broad: "fixture" } },
    events: [
      {
        type: "scorer.done",
        key: "api:a",
        ok: false,
        error: "no output",
        usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0 },
      },
      { type: "checker.done", key: "batch", unruled: 3, confirmed: 1, refuted: 2 },
      { type: "broad.done", ok: false, error: "timeout" },
      { type: "run.done", unruled: 2 },
    ],
  } as unknown as RunDetail;
  const result = coverage(detail);
  expect(result).toMatchObject({
    incomplete: true,
    missing: 1,
    unknownUsage: true,
    broad: "failed",
    checker: { unruled: 3, total: 6 },
    unresolved: 2,
  });
  expect(result.failures).toEqual(["api:a failed · no output", "Broad Read failed · timeout"]);
  expect(result.checker.reasons[0]).toContain("reason unknown");
  assert(detail.scoreboard?.criteria[0] && detail.scoreboard.models);
  expect(missingReason(detail.scoreboard.criteria[0])).toContain("disagreed on guard");
  detail.events = [];
  expect(coverage(detail).broad).toBe("requested but unavailable");
  detail.scoreboard.models.broad = null;
  expect(coverage(detail).broad).toBe("off");
  detail.broadMeta = { carriedFromRunId: "earlier", freshCount: 1, totalCount: 2 };
  expect(coverage(detail).broad).toContain("inherited report from earlier");
  detail.scoreboard.criteria = [];
  expect(coverage(detail).incomplete).toBe(true);
  detail.scoreboard.coverage = auditCoverage([{ grade: "A" }], [], 4, [], 0, false);
  expect(coverage(detail)).toMatchObject({ missing: 0, unresolved: 4, incomplete: true });
});

test("replay starts from zero, pins latest, ignores bad lines and stale callbacks", async () => {
  const streams: Stream[] = [];
  class Stream {
    onmessage?: (message: { data: string }) => void;
    onerror?: () => void;
    constructor(public url: string) {
      streams.push(this);
    }
    send(event: object) {
      this.onmessage?.({ data: JSON.stringify({ ...event, at: new Date().toISOString() }) });
    }
    close() {}
  }
  const original = globalThis.EventSource;
  Object.assign(globalThis, { EventSource: Stream });
  const targets: string[] = [];
  let state = initialLiveState();
  const stop = followRun(
    "sandbox",
    "latest",
    (s) => {
      state = s;
    },
    () => {},
    (id, done) => targets.push(id + done),
  );
  try {
    const first = streams[0];
    assert(first);
    first.onmessage?.({ data: "{" });
    first.send({ type: "run.failed" });
    first.send({ type: "run.started", repo: "sandbox", sha: "a", commitUrl: null, areas: [], runId: "one" });
    const job = {
      type: "scorer.done",
      key: "a",
      ok: true,
      durationMs: 1,
      usage: { inputTokens: 5, outputTokens: 2, cacheWriteTokens: 0, cachedInputTokens: 0, costUsd: 1 },
    };
    first.send(job);
    first.onerror?.();
    expect(state.terminal).toBeNull();
    await Bun.sleep(1100);
    const second = streams[1];
    assert(second);
    expect(second.url).toEndWith("/one/stream");
    first.send({ type: "run.failed", error: "late" });
    second.send(job);
    expect(state.usage?.inputTokens).toBe(5);
    second.send({ type: "run.done", passing: 1, counted: 1, unruled: 0 });
    second.send({ type: "run.failed", error: "late" });
    expect(targets).toEqual(["onefalse", "onetrue"]);
    expect(state.terminal).toBe("done");
  } finally {
    stop();
    Object.assign(globalThis, { EventSource: original });
  }
});

import { applyLiveEvent } from "../src/shared/live-progress";

test("missing evidence settles as ungraded and clears a provisional letter", () => {
  const cell = {
    type: "cell.state" as const,
    area: "voice",
    angle: "scale",
    criterionId: "queue",
    at: "2026-12-12T10:00:00Z",
  };
  const partial = applyLiveEvent(initialLiveState(), {
    ...cell,
    state: "scorer-a",
    provisionalGrade: "A",
    votes: { a: { bound: true } },
  });
  for (const state of ["settled", "failed"] as const) {
    const final = applyLiveEvent(partial, { ...cell, state, grade: null }).cells.queue;
    assert(final);
    expect(final.provisionalGrade).toBeNull();
    expect(final.votes?.a?.bound).toBe(true);
    expect(final.state).toBe("settled");
    expect(final.grade).toBeNull();
  }
});

import { executionJobs } from "../ui/src/components/executionJobs";

test("queued pairs follow declared chunk slots and disappear when the plan is uncertain or terminal", () => {
  const split = {
    type: "area.split" as const,
    area: "server",
    at: "2026-12-12T10:00:00Z",
    totalTokens: 10,
    chunks: [{ id: "server#1", fileCount: 1, tokens: 10 }],
  };
  const state = applyLiveEvent(initialLiveState(), split);
  state.activeSlots = ["a", "b"];
  state.expectedScorerCalls = 2;
  const failed = applyLiveEvent(state, {
    type: "scorer.done",
    key: "server#1:a",
    area: "server",
    slot: "a",
    at: split.at,
    ok: false,
    durationMs: 10,
  });
  expect(executionJobs(failed, [split]).map((j) => [j.key, j.status])).toEqual([
    ["server#1:a", "failed"],
    ["server#1:b", "queued"],
  ]);
  expect(executionJobs({ ...failed, terminal: "failed" }, [split])).toEqual(Object.values(failed.jobs));
  expect(executionJobs({ ...failed, expectedScorerCalls: 1 }, [split])).toEqual(Object.values(failed.jobs));
  expect(executionJobs(failed, [])).toEqual(Object.values(failed.jobs));
});

test("missing usage and failed tools stay visible even with a complete scoreboard", () => {
  const detail = {
    scoreboard: {
      criteria: [{ grade: "A" }],
      coverage: auditCoverage([{ grade: "A" }], [], 0, [], 0, false),
    },
    events: [
      { type: "static.tool.done", tool: "lint", status: "failed", findingCount: 0 },
      { type: "scorer.done", key: "app:a", ok: true },
    ],
    staticDossier: { tools: [{ tool: "lint", status: "failed" }] },
  } as unknown as RunDetail;
  expect(coverage(detail)).toMatchObject({ unknownUsage: true, failedTools: ["lint"], incomplete: true });
});

test("legacy breakdown preserves recorded coverage and distinguishes uncertain and carried results", () => {
  const saved = auditCoverage([{ grade: "A" }, { grade: null }, { grade: "B" }], [], 5, [], 0, false);
  delete saved.decisions;
  const detail = {
    scoreboard: {
      coverage: saved,
      criteria: [
        { grade: "A", trend: "carried" },
        { grade: null },
        { grade: "B", single: true },
        { grade: "A", counted: false },
      ],
    },
  } as unknown as RunDetail;
  const report = coverage(detail);
  expect(report).toMatchObject({ missing: 1, total: 3, unresolved: 5 });
  expect(report.decisions).toContain("1 B or better · 0 below B · 1 single source · 1 undecided · 1 carried");
  expect(saved.decisions).toBeUndefined();
  detail.events = [
    {
      type: "run.done",
      at: "2026-12-12T10:00:00Z",
      passing: 0,
      counted: 3,
      unruled: 5,
      coverage: auditCoverage(
        [{ grade: "C" }, { grade: null }, { grade: "B", single: true }],
        [],
        5,
        [],
        0,
        false,
      ),
    },
  ];
  expect(coverage(detail).decisions).toContain("confirmed for 0");
});

import { cellSummary, criterionGrid } from "../ui/src/components/criterionGrid";

test("each angle keeps its column across gaps and groups every check without moving the source tiles", () => {
  const tiles = [
    { area: "web", angle: "scale", id: "two" },
    { area: "api", angle: "gating", id: "guard" },
    { area: "web", angle: "scale", id: "one" },
  ];
  const { angles, rows } = criterionGrid(tiles);
  expect(angles).toEqual(["gating", "scale"]);
  expect(rows.map((row) => row.cells.map((c) => c.checks?.map((t) => t.id)))).toEqual([
    [undefined, ["one", "two"]],
    [["guard"], undefined],
  ]);
  expect(tiles[0]?.id).toBe("two");
});

test("one intersection shows its lowest known grade, flagging partial coverage and provisional work", () => {
  const a = { label: "A" },
    e = { label: "E" },
    unknown = { label: "?" },
    failed = { label: "!" };
  expect(cellSummary([a, e])).toEqual({ primary: e, partial: false, provisional: false });
  expect(cellSummary([unknown, e, unknown])).toEqual({ primary: e, partial: true, provisional: false });
  expect(cellSummary([unknown, unknown])).toEqual({ primary: unknown, partial: false, provisional: false });
  expect(cellSummary([a, failed]).primary).toBe(failed);
  expect(cellSummary([a, { label: "C", provisional: true }])).toMatchObject({
    primary: { label: "C" },
    provisional: true,
  });
});

test("the displayed grade keeps its own state even with pending or failed siblings", () => {
  const provisional = { label: "A", provisional: true };
  const settled = { label: "E" };
  for (const items of [
    [provisional, settled],
    [settled, provisional],
  ]) {
    expect(cellSummary(items)).toMatchObject({ primary: settled, provisional: false });
  }
  expect(cellSummary([provisional, { label: "!" }])).toMatchObject({
    primary: { label: "!" },
    provisional: false,
  });
});

import { partialUsage } from "../src/core/coverage";
import { recordedCellState } from "../src/shared/live-progress";

test("timeline and inspector distinguish failed calls from historical unknowns", () => {
  expect(recordedCellState({ state: "failed", grade: null })).toBe("settled");
  expect(recordedCellState({ state: "failed" })).toBe("failed");
});
test("missing usage is unknown except for reused calls", () => {
  const calls = [{ type: "scorer.done", ok: true, key: "app:a" }] as unknown as Parameters<
    typeof partialUsage
  >[0];
  expect(partialUsage(calls)).toBe(true);
  expect(auditCoverage([], calls, 0, [], 0, false).unknownUsage).toBe(true);
  expect(partialUsage(calls.map((e) => ({ ...e, reused: true })))).toBe(false);
});
