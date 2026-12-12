import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scopeFindings } from "../src/core/batches";
import { combineEvidence, validateEvidence, verifyRuling } from "../src/core/evidence";
import { mergeCriterion } from "../src/core/merge";
import { MapSchema, RawScoreSchema, StaticDossierSchema } from "../src/core/schemas";
import type { SelectedModel } from "../src/discovery/tiers";
import { EventLog } from "../src/engine/events";
import { evidenceKey, indexInputs } from "../src/engine/inputs";
import { prepareAreaChunks } from "../src/engine/pipeline-chunks";
import { assembleScoreboard, carryForwardUntouched } from "../src/engine/pipeline-settle";
import { runDualScorers, validateChunkPreflight } from "../src/engine/scoring";
import { evaluateMeasuredCriteria } from "../src/engine/static-clauses";

const c = {
  id: "core.query",
  area: "core",
  angle: "scale",
  question: "Bounded?",
  labels: { A: "best", B: "ok", C: "some", D: "few", E: "none" },
  checks: [
    { id: "reads", grade: "D", mode: "all", ask: "All bounded?" },
    { id: "cursor", grade: "B", mode: "any", ask: "Cursor exists?" },
    { id: "links", grade: "A", mode: "global", ask: "Consistent?" },
  ] as const,
};
const map = MapSchema.parse({
  repo: "test",
  areas: [{ key: "core", scope: ["*.ts"] }],
  criteria: [{ ...c, scope: ["a.ts"] }],
});
function first<T>(items: T[]): T {
  if (!items[0]) throw new Error("missing fixture");
  return items[0];
}
const criterion = first(map.criteria);
const dossier = StaticDossierSchema.parse({ generatedAt: "now", languages: [], tools: [], findings: [] });
const raw = RawScoreSchema.parse({
  area: "core",
  grades: [
    {
      id: c.id,
      why: "checked",
      checks: { reads: false, cursor: true, links: true },
      rows: [
        { file: "a.ts", verdict: "problem", clause: "reads", text: "fake()" },
        { file: "a.ts", verdict: "fine", clause: "cursor", text: "cursor()" },
        { file: "other.ts", verdict: "fine", clause: "links", text: "cursor()" },
      ],
    },
  ],
});
test("validate each chunk before reduction, including the first and out-of-scope witnesses", () => {
  const g = first(validateEvidence(raw, [criterion], new Map([["a.ts", "cursor()"]])).grades);
  expect(g.checks).toEqual({ reads: null, cursor: true, links: null });
  const good = { ...g, checks: { reads: true, cursor: false, links: true } };
  for (const order of [
    [good, g],
    [g, good],
  ])
    expect(combineEvidence(criterion, order)?.checks).toEqual(g.checks);
  expect(combineEvidence(criterion, [good, undefined])?.checks.reads).toBeNull();
});
test("a refuted lone accusation is unknown and samples cannot prove universal compliance", () => {
  const row = mergeCriterion({
    criterion,
    staticAnswers: {},
    rawA: first(raw.grades),
    rawB: null,
    rulings: { "core.query|reads|a": false },
    previousGrade: null,
  });
  expect(row.record.grade).toBeNull();
  const quote = { file: "a.ts", text: "cursor()" };
  const claim = {
    slot: "a" as const,
    mode: "all",
    ask: "bounded?",
    why: "",
    quotes: [quote],
    missing: true,
    positive: false,
    criterionId: c.id,
    clauseId: "reads",
    key: "k",
  };
  expect(verifyRuling(claim, "insufficient")).toBeUndefined();
  expect(verifyRuling(claim, "compliance", quote)).toBeUndefined();
  expect(verifyRuling(claim, "failure", { ...quote, text: "madeUp" })).toBeUndefined();
  expect(verifyRuling({ ...claim, mode: "any" }, "compliance", quote)).toEqual({ failure: false, quote });
});
async function fixture(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "audit-evidence-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
test("measure once, distinguish crash from violation", () =>
  fixture(async (dir) => {
    const command = "echo run >> count";
    const commands = [command, command, "echo a.ts:3:error; exit 1", "exit 1"];
    const checks = commands.map((cmd, i) => ({
      id: String(i),
      ask: "ok?",
      grade: i === 0 ? "A" : "B",
      measured: { command: cmd },
    }));
    const answers: Record<string, Record<string, boolean | null>> = {};
    await evaluateMeasuredCriteria(
      MapSchema.parse({ ...map, criteria: [{ ...criterion, checks }] }),
      dir,
      answers,
    );
    expect(answers[c.id]).toEqual({ 0: true, 1: true, 2: false, 3: null });
    expect(await readFile(join(dir, "count"), "utf8")).toBe("run\n");
  }));
const model: SelectedModel = {
  effort: "medium",
  model: {
    id: "fixture",
    provider: "openai",
    source: "cli",
    tier: "middle",
    defaultEffort: "medium",
    cli: "codex",
    contextWindow: 100000,
  },
};
test("scope, dependency invalidation, preflight and exact partial reuse without live models", () =>
  fixture(async (dir) => {
    const paths = ["a.ts", "b.ts", "c.ts", "a.test.ts"];
    for (const f of paths) await writeFile(join(dir, f), "cursor()");
    const edges = [
      { from: "a.ts", to: "b.ts" },
      { from: "b.ts", to: "c.ts" },
      { from: "a.test.ts", to: "a.ts" },
    ];
    const index = () => indexInputs(dir, paths, edges, map, dossier, "abc");
    const before = await index();
    expect(before.scopes.get(c.id)).toEqual(["a.test.ts", "a.ts"]);
    await writeFile(join(dir, "c.ts"), "changed");
    expect((await index()).inputs[c.id]).not.toBe(before.inputs[c.id]);
    const events = new EventLog(join(dir, "events.jsonl"));
    const { tasks } = await prepareAreaChunks(dir, dir, paths, edges, map, dossier, events, {
      index: await index(),
      answers: {},
    });
    const task = first(tasks);
    expect(validateChunkPreflight([{ ...task, budget: 1 }], [model])).toContain("budget");
    const key = evidenceKey(task, model);
    expect(key).not.toBe(evidenceKey(task, { ...model, effort: "low" }));
    const prior = join(dir, "prior");
    await mkdir(prior);
    const complete = {
      ...raw,
      grades: raw.grades.map((g) => ({
        ...g,
        checks: { ...g.checks, reads: true },
        rows: g.rows.map((r) => ({ ...r, file: "a.ts" })),
      })),
    };
    for (const slot of ["a", "b"])
      await writeFile(join(prior, `evidence-${slot}-${key}.json`), JSON.stringify(complete));
    const result = await runDualScorers({
      tasks,
      scorerA: model,
      scorerB: model,
      srcDir: dir,
      runDir: dir,
      reuseDir: prior,
      events,
    });
    expect(result.reused).toBe(2);
    expect(result.slotA.byCriterion.get(c.id)?.checks.links).toBe(true);
  }));

test("external findings obey exclusions even with absolute paths", () => {
  const base = {
    tool: "biome",
    rule: "lint",
    angle: "style",
    line: 1,
    severity: "warning" as const,
    message: "bad",
  };
  const files = ["/repo/apps/android/a.ts", "apps/android/b.ts", "/repo/src/a.ts"];
  expect(
    scopeFindings(
      files.map((file) => ({ ...base, file })),
      "/repo",
      ["apps/android/**"],
    ),
  ).toEqual([{ ...base, file: "src/a.ts" }]);
});

test("a partial run keeps history but invalidates changed and legacy evidence", async () => {
  const { record } = mergeCriterion({
    criterion,
    staticAnswers: { reads: true, cursor: true, links: true },
    rawA: null,
    rawB: null,
    rulings: {},
    previousGrade: null,
  });
  const { scoreboard } = assembleScoreboard({
    runId: "r1",
    slug: "test",
    sha: "abc",
    commitUrl: null,
    models: { scorerA: null, scorerB: null, broad: null },
    merged: [record],
    callersByFile: {},
  });
  const carry = (hash: string) =>
    carryForwardUntouched([], ".", "test", "r2", true, map, scoreboard, { [criterion.id]: hash });
  expect(first(await carry("x")).stale).toBe(true);
  record.inputHash = "x";
  expect(first(await carry("x")).grade).toBe("A");
  expect(first(await carry("y"))).toMatchObject({ grade: null, previous: "A", stale: true });
});

test("repack overflow without skipping the remaining files", () =>
  fixture(async (dir) => {
    const paths = ["a.ts", "a.test.ts"];
    for (const file of paths) await writeFile(join(dir, file), "x".repeat(1950));
    const edges = [{ from: "a.test.ts", to: "a.ts" }];
    const index = await indexInputs(dir, paths, edges, map, dossier, "sha");
    const { tasks } = await prepareAreaChunks(
      dir,
      dir,
      paths,
      edges,
      map,
      dossier,
      new EventLog(join(dir, "events.jsonl")),
      { index, answers: {}, maxTokensPerChunk: 1300 },
    );
    expect(tasks.flatMap((t) => t.files).sort()).toEqual(paths.sort());
    expect(tasks.length).toBe(2);
    expect(validateChunkPreflight(tasks, [model])).toBeNull();
  }));
