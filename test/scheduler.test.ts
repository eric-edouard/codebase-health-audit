import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAdmission, hostPressure } from "../src/core/admission";
import { MapSchema } from "../src/core/schemas";
import { EventLog } from "../src/engine/events";
import { Scheduler } from "../src/engine/scheduler";
import { runCrossCheckers, runDualScorers } from "../src/engine/scoring";
import { evaluateMeasuredCriteria, prepareDependencies } from "../src/engine/static-clauses";
import { startUiServer } from "../src/server";
import { applyLiveEvent, computeLiveProgress, initialLiveState } from "../src/shared/live-progress";

test("all healthy work starts, pressure and manual reductions drain without cancellation", () => {
  const q = createAdmission();
  const order: number[] = [];
  const add = (n: number) => q.enqueue(() => order.push(n));
  for (let i = 0; i < 14; i++) add(i);
  expect(q.pump(0).active).toBe(14);
  expect(hostPressure(1, [20, 7], 8)).toBeNull();
  expect(hostPressure(2, [1, 1], 8)).toBe("memory");
  expect(hostPressure(4, [1, 1], 8)).toBe("memory");
  expect(hostPressure(1, [9, 9], 8)).toBe("load");
  q.configure(null, "load", 14);
  add(14);
  expect(q.pump(1)).toMatchObject({ active: 14, queued: 1, limit: 7, reason: "load" });
  q.configure(2, null, 14);
  for (let i = 0; i < 12; i++) q.finish(2, 0, true);
  expect(q.pump(2).queued).toBe(1);
  q.configure(4, null, 14);
  expect(q.pump(3).active).toBe(3);
  q.finish(4, 0, false, "timeout");
  add(15);
  add(16);
  expect(q.pump(5)).toMatchObject({ limit: 0, reason: "timeout", queued: 2 });
  q.finish(6, 0, true);
  q.finish(7, 0, true);
  expect(q.pump(2004).active).toBe(1);
  q.finish(2005, 2004, true);
  expect(q.pump(2005).limit).toBe(2);
  expect(order).toEqual(Array.from({ length: 17 }, (_, i) => i));
});

async function fixture(work: (root: string, dir: string, events: EventLog) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "admission-"));
  const dir = join(root, "demo", "live");
  mkdirSync(dir, { recursive: true });
  try {
    await work(root, dir, new EventLog(join(dir, "events.jsonl")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test(
  "throttling after long stderr affects only its provider, validation retries once and successful jobs never repeat",
  () =>
    fixture(async (_, dir, events) => {
      const scorer = (id: string) => {
        const cli = join(dir, id);
        writeFileSync(
          cli,
          `#!/bin/sh
cd "$(dirname "$0")" || exit 1
read key
echo "$key" >> ${id}.calls
if [ "${id}" = a ] && [ "$key" = one ] && mkdir first 2>/dev/null; then
 printf '%0400d HTTP 429' 0 >&2; exit 1
fi
if [ "$key" = bad ]; then echo '{}'; exit; fi
case "$key" in You*) cat checker.json; exit;; esac
echo '{"area":"core","grades":[{"id":"x","checks":{"a":true,"b":true,"c":true},"why":"'"$key"'","rows":[]}]}'
`,
          { mode: 0o755 },
        );
        return {
          effort: "medium" as const,
          model: {
            id,
            provider: id,
            cli,
            contextWindow: 10000,
            tier: "middle" as const,
            defaultEffort: "medium" as const,
            source: "config" as const,
          },
        };
      };
      const criteria = MapSchema.parse({
        repo: "demo",
        areas: [{ key: "core" }],
        criteria: [
          {
            area: "core",
            id: "x",
            angle: "scale",
            question: "ok?",
            labels: { A: "a", B: "b", C: "c", D: "d", E: "e" },
            checks: ["a", "b", "c"].map((id) => ({ grade: id.toUpperCase(), id, ask: "ok?" })),
          },
        ],
      }).criteria;
      const good = ["one", "two", ...Array.from({ length: 9 }, (_, i) => String(i))];
      const tasks = [...good, "bad"].map((key, i) => ({
        area: "core",
        chunkId: key,
        prompt: `${key}\n`,
        files: [],
        dependencyHash: key,
        budget: 100,
        fileCount: 0,
        tokens: 12 - i,
        criteria,
      }));
      const opts = { tasks, scorerA: scorer("a"), scorerB: scorer("b"), srcDir: dir, runDir: dir, events };
      const { slotA, slotB, scheduler } = await runDualScorers(opts);
      expect(slotA.byCriterion.get("x")?.why).toEqual(good.join("\n"));
      expect(slotB.byCriterion.get("x")?.why).toEqual(good.join("\n"));
      const calls = async (id: string) =>
        (await Bun.file(join(dir, `${id}.calls`)).text()).trim().split("\n").sort();
      expect(await calls("a")).toEqual([...good, "bad", "bad", "one"].sort());
      expect(await calls("b")).toEqual([...good, "bad", "bad"].sort());
      const log = await events.readAll();
      const states = log.filter((e) => e.type === "provider.state");
      for (const provider of ["a", "b"]) {
        const wave = states.filter((e) => e.provider === provider);
        expect(wave.some((e) => e.active === (wave[0]?.limit ?? 12))).toBe(true);
      }
      expect(
        log.some((e) => e.type === "provider.state" && e.provider === "a" && e.reason === "throttle"),
      ).toBe(true);
      expect(log.findIndex((e) => e.type === "scorer.done" && e.key === "two:b")).toBeLessThan(
        log.findIndex((e) => e.type === "scorer.done" && e.key === "one:a"),
      );
      const { keys, quote } = checkerFixture(dir);
      const decisions = await runCrossCheckers({
        ...opts,
        tasks: tasks.map((task) => ({ ...task, files: ["sample"] })),
        scheduler,
        claims: keys.map((key) => ({
          slot: "a" as const,
          key,
          criterionId: "x",
          clauseId: "a",
          ask: "ok?",
          why: "",
          quotes: [{ ...quote, line: 1 }],
          positive: true,
          mode: "all" as const,
        })),
      });
      expect(decisions).toEqual({ valid: { failure: true, quote, reason: "supported by sample" } });
      expect((await events.readAll()).some((e) => e.type === "checker.started" && e.model === "b")).toBe(
        true,
      );
    }),
  10000,
);

test("disk runs, same-origin limits, applied change, legacy and terminal rejection", () =>
  fixture(async (root, dir, events) => {
    const server = startUiServer({ repo: root, runsDir: root, port: 0, uiDistDir: root });
    const base = `http://127.0.0.1:${server.port}`;
    const post = (limit: unknown, provider = "p", id = "live", origin = base) =>
      fetch(`${base}/api/runs/demo/${id}/limit`, {
        method: "POST",
        headers: { origin },
        body: JSON.stringify({ provider, limit }),
      }).then((r) => r.status);
    const at = new Date().toISOString();
    events.emit({
      type: "run.started",
      at,
      runId: "live",
      repo: "demo",
      areas: [],
      sha: "abc",
      commitUrl: null,
    });
    events.emit({ type: "phase.changed", phase: "scoring", at, detail: "" });
    try {
      expect(await post(2)).toBe(409);
      const scheduler = new Scheduler(dir, events);
      const pending = Promise.withResolvers<void>();
      const running = scheduler.stage(
        ["p"],
        (p) => p,
        async (p) => {
          const finish = await scheduler.acquire(p);
          await pending.promise;
          finish(true);
        },
      );
      try {
        expect(await post(1, "p", "live", "https://elsewhere.test")).toBe(403);
        expect(await post(0)).toBe(400);
        expect(await post(1.5)).toBe(400);
        expect(await post(1, "unknown")).toBe(409);
        expect(await post(1, "p", "a%2fb")).toBe(400);
        symlinkSync(dir, join(root, "demo", "symlink"));
        expect(await post(1, "p", "symlink")).toBe(400);
        expect(await post(2)).toBe(202);
        await Bun.sleep(1100);
        expect((await events.readAll()).some((e) => e.type === "provider.state" && e.requested === 2)).toBe(
          true,
        );
        expect(await post(null)).toBe(202);
      } finally {
        pending.resolve();
        await running;
      }
      const old = join(root, "demo", "old");
      mkdirSync(old);
      new EventLog(join(old, "events.jsonl")).emit({
        type: "graph.done",
        at: "2020-01-01",
        fileCount: 0,
        edgeCount: 0,
        cycleCount: 0,
        twoWayPairCount: 0,
      });
      const history = async () =>
        (await fetch(`${base}/api/runs`)).json() as Promise<
          Record<"activeRuns" | "failedRuns" | "stalledRuns", [{ runId: string; phase: string }]>
        >;
      expect((await history()).activeRuns[0].runId).toBe("live");
      expect((await history()).stalledRuns[0].phase).toBe("preparing");
      events.emit({ type: "run.failed", at, error: "failed" });
      expect(await post(3)).toBe(409);
      expect((await history()).failedRuns[0].runId).toBe("live");
      writeFileSync(join(root, "index.html"), "hello");
      expect((await fetch(base)).headers.get("cache-control")).toBe("no-cache");
      expect((await fetch(`${base}/assets/gone.js`)).status).toBe(404);
    } finally {
      server.stop(true);
    }
  }));

test("setup and measurements report timing without exposing commands", () =>
  fixture(async (_, dir, events) => {
    const map = MapSchema.parse({
      repo: "demo",
      setup: "true",
      areas: [{ key: "core" }],
      criteria: [
        {
          id: "test",
          area: "core",
          angle: "scale",
          question: "ok?",
          labels: { A: "a", B: "b", C: "c", D: "d", E: "e" },
          measured: { command: "echo 42", max: { A: 43 } },
        },
      ],
    });
    await evaluateMeasuredCriteria(map, dir, events, await prepareDependencies(map, dir, events));
    const log = await events.readAll();
    expect(JSON.stringify(log)).not.toContain("echo");
    const live = log.reduce(applyLiveEvent, initialLiveState());
    expect(Object.values(live.measurements).map((m) => m.status)).toEqual(["done", "done"]);
    expect(computeLiveProgress(live, Date.parse(live.lastEventAt ?? "") + 123).activityAgeMs).toBe(123);
  }));

function checkerFixture(dir: string) {
  writeFileSync(join(dir, "sample"), "example");
  const keys = ["absent", "blank", "valid"];
  const quote = { file: "sample", text: "example" };
  writeFileSync(
    join(dir, "checker.json"),
    JSON.stringify({
      rulings: Object.fromEntries(keys.map((k) => [k, "failure"])),
      proof: Object.fromEntries(keys.map((k) => [k, quote])),
      reasons: { blank: "  ", valid: "  supported by sample  " },
    }),
  );
  return { keys, quote };
}
