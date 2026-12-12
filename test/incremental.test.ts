import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { combineEvidence, validateEvidence, verifyRuling } from "../src/core/evidence";
import { mergeCriterion, supportRequests } from "../src/core/merge";
import { MapSchema, RawScoreSchema, StaticDossierSchema } from "../src/core/schemas";
import { scopeFindings } from "../src/core/scope";
import type { SelectedModel } from "../src/discovery/tiers";
import { EventLog } from "../src/engine/events";
import { evidenceKey, indexInputs } from "../src/engine/inputs";
import { planEvidence } from "../src/engine/pipeline";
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
const local = { ...criterion, checks: criterion.checks?.filter((ch) => ch.mode !== "global") };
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
    expect(combineEvidence(local, order)?.checks).toEqual({ reads: null, cursor: true });
  expect(() => combineEvidence(criterion, [good, g])).toThrow("Global");
  expect(combineEvidence(local, [good, undefined])?.checks.reads).toBeNull();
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
    slot: "missing" as const,
    mode: "all" as const,
    ask: "bounded?",
    why: "",
    quotes: [quote],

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
test("a positive vote never turns a sample into universal or global proof", () => {
  const quote = { file: "proof.ts", text: "bounded()" };
  const claim = {
    slot: "a" as const,
    mode: "all" as const,
    positive: true,
    criterionId: c.id,
    clauseId: "reads",
    key: "core.query|reads|a",
    ask: "bounded?",
    why: "",
    quotes: [quote],
  };
  const global = { ...claim, mode: "global" as const };
  expect(checkerPlan([global, claim]).skipped).toEqual([global.key]);
  expect(verifyRuling(global, "compliance", quote)).toBeUndefined();
  expect(verifyRuling(claim, "compliance", quote)).toBeUndefined();
  expect(verifyRuling({ ...claim, mode: "any" }, "failure", quote)).toBeUndefined();
  expect(verifyRuling({ ...claim, mode: "any" }, "compliance", quote)).toEqual({ failure: false, quote });
  const grade = first(raw.grades);
  for (const failure of [true, false]) {
    const ruling = verifyRuling({ ...claim, complete: !failure }, failure ? "failure" : "compliance", quote);
    if (!ruling) throw new Error("missing proof");
    const { record } = mergeCriterion({
      criterion,
      staticAnswers: {},
      rawA: grade,
      rawB: { ...grade, checks: { reads: true } },
      rulings: { [claim.key]: ruling },
      previousGrade: null,
    });
    expect(record.checks.reads).toBe(!failure);
    if (failure) expect(record.quotesByClause.reads).toContainEqual(quote);
    else expect(record.quotesByClause.reads).not.toContainEqual(quote);
  }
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
    const { answers } = await evaluateMeasuredCriteria(
      MapSchema.parse({ ...map, criteria: [{ ...criterion, checks }] }),
      dir,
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
    await writeFile(join(dir, "package.json"), "{}");
    const configured = async () => indexInputs(dir, [...paths, "package.json"], edges, map, dossier, "abc");
    const previous = (await configured()).inputs[c.id];
    await writeFile(join(dir, "package.json"), '{"type":"module"}');
    expect((await configured()).inputs[c.id]).not.toBe(previous);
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

import { auditCoverage, formatCoverage } from "../src/core/coverage";
import { checkMode, GeneratedMapSchema } from "../src/core/schemas";
import { addUsage, emptyUsage } from "../src/core/usage";
import { recommendModels } from "../src/discovery/tiers";
import { runBroadRead } from "../src/engine/broad";
import {
  checkerBatches,
  checkerPayload,
  checkerPlan,
  resolveQuoteLines,
} from "../src/engine/checker-context";
import { selectScope } from "../src/engine/inputs";
import { summarizeRunEvents } from "../src/engine/status";
import { ensureWorkspaceArea } from "../src/engine/workspace-area";
import { invokeLlmJson } from "../src/llm/adapters";
import { parseCliEnvelope } from "../src/llm/envelope";
import { runCommand } from "../src/static/exec";
import { extractJsonFromText } from "../src/static/parsers";

test("nested scorer replies keep numeric code and valid escapes while masking secrets on both streams", async () => {
  const literal = "const PER_TOKEN = 300;";
  const secret = 'private"quote\\value';
  const reply = JSON.stringify({
    ...raw,
    grades: [
      {
        ...first(raw.grades),
        why: literal,
        fix: `TOKEN = "hidden-value" ${secret}`,
        rows: [{ file: "a.ts", clause: "reads", verdict: "problem", text: literal }],
      },
    ],
  });
  for (const cli of ["codex", "claude"]) {
    const envelope =
      cli === "codex"
        ? `${JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: reply } })}\n${JSON.stringify({ type: "turn.completed", usage: { input_tokens: 3 } })}`
        : JSON.stringify({ result: reply });
    const res = await runCommand(["sh", "-c", "tee /dev/stderr"], {
      stdin: envelope,
      env: { TEST_SECRET: secret },
    });
    for (const output of [res.stdout, res.stderr]) {
      expect(output).not.toContain("hidden-value");
      expect(output).not.toContain("private");
      const score = RawScoreSchema.parse(extractJsonFromText(parseCliEnvelope(cli, output, "", "m").text));
      expect(first(score.grades).why).toBe(literal);
      expect(first(first(score.grades).rows).text).toBe(literal);
      expect(first(score.grades).fix).toContain("REDACTED");
    }
  }
  const malformed = await runCommand(["cat"], {
    stdin: '{"text":"password=do-not-leak\nPER_TOKEN = not-numeric\nTOKEN=300;',
  });
  expect(malformed.stdout).not.toMatch(/do-not-leak|not-numeric|300/);
});

test("legacy maps default visibly, generated modes required, empty and excluded scopes cannot count", () => {
  const legacy = { ...criterion, checks: criterion.checks?.map((ch) => ({ ...ch, mode: undefined })) };
  const old = MapSchema.parse({ ...map, criteria: [legacy] });
  expect(checkMode(first(first(old.criteria).checks ?? []))).toBe("all");
  expect(GeneratedMapSchema.safeParse(old).success).toBe(false);
  expect(GeneratedMapSchema.safeParse(map).success).toBe(true);
  expect(
    MapSchema.safeParse({
      ...map,
      criteria: [{ ...criterion, checks: c.checks.map((ch) => ({ ...ch, mode: "guess" })) }],
    }).success,
  ).toBe(false);
  const files = [
    "apps/web/package.json",
    "packages/core/tsconfig.build.json",
    ".fallowrc.json",
    "scripts/gen/fallowrc.ts",
  ];
  const selected = selectScope(ensureWorkspaceArea({ ...map, exclude: ["a.ts"] }), [
    ...files,
    "a.ts",
    "b.ts",
  ]);
  expect(selected.excluded).toEqual([{ id: c.id, reason: "fully excluded" }]);
  expect(selected.map.criteria.every((x) => x.area === "workspace" && x.checks?.every((ch) => ch.mode))).toBe(
    true,
  );
  expect(selected.scopes.get("workspace-reuse")).toEqual(files);
  expect(selectScope(map, ["b.ts"]).excluded[0]?.reason).toBe("no matching tracked files");
  expect(selectScope(map, ["b.ts"]).map.criteria).toEqual([]);
  const g = first(raw.grades);
  const yes = { ...g, checks: { reads: true, cursor: true, links: true } };
  const no = { ...g, checks: { reads: false, cursor: false, links: false } };
  expect(combineEvidence(local, [yes, undefined])?.checks).toEqual({
    reads: null,
    cursor: true,
  });
  expect(combineEvidence(local, [no, undefined])?.checks).toEqual({
    reads: false,
    cursor: null,
  });
  expect(combineEvidence(local, [no, yes])?.checks).toEqual({ reads: false, cursor: true });
});

function checkerFixture(files: string[]) {
  const task = {
    files,
    criteria: [criterion],
    area: "core",
    chunkId: "one",
    dependencyHash: "abc",
    tokens: 9000,
    fileCount: 10,
    prompt: "",
    budget: 10000,
  };
  const claim = {
    key: "k",
    criterionId: c.id,
    clauseId: "cursor",
    slot: "missing" as const,
    mode: "any" as const,
    ask: "cursor exists?",
    why: "",

    positive: false,
    quotes: [{ file: "../outside", text: "secret" }],
  };
  return { task, claim };
}
test("checker retrieves late in-scope evidence and distinguishes bounded samples from full coverage", () =>
  fixture(async (dir) => {
    const files = Array.from({ length: 10 }, (_, i) => `${i}.ts`);
    for (const file of files)
      await writeFile(join(dir, file), "x".repeat(3500) + (file === "9.ts" ? " cursor()" : ""));
    const { task, claim } = checkerFixture(files);
    await writeFile(join(dir, "wide.ts"), `first()\n${"x".repeat(26000)}\nsecond(   end )`);
    const cited = first(
      await resolveQuoteLines(
        [
          {
            ...claim,
            quotes: [
              { file: "wide.ts", text: "first()" },
              { file: "wide.ts", text: "second( end )" },
            ],
          },
        ],
        dir,
        [{ ...task, files: ["wide.ts"] }],
      ),
    );
    expect(cited.complete).toBe(false);
    const full = await resolveQuoteLines(
      [
        { ...claim, mode: "global" },
        { ...claim, mode: "all", key: "y" },
      ],
      dir,
      [{ ...task, files: ["wide.ts"] }],
      50000,
    );
    expect(full.every((x) => x.complete)).toBe(true);
    expect(checkerBatches([...full, cited])).toHaveLength(2);
    expect(checkerPayload(full).split("second(   end )")).toHaveLength(2);
    expect(checkerBatches(Array(16).fill(first(full))).map((b) => b.length)).toEqual([15, 1]);
    expect(cited.quotes.map((q) => q.text).join(" ")).toContain("second(   end )");
    expect(cited.quotes[0]?.text).toContain("first()");
    expect(cited.quotes.reduce((sum, q) => sum + q.text.length + q.file.length + 32, 0)).toBeLessThanOrEqual(
      24000,
    );
    const context = {
      "archive-copy-worker.ts": "copyArchiveFile(input)",
      "backup.test.ts": "expect(copyArchiveFile).toHaveBeenCalled()",
      "upload.ts": "upload(buffer)",
      "who.ts": "descriptor.handleAliases(user)",
      "who.test.ts": 'import "whatsapp-lids"',
      "plugin-release.test.ts": "expect(plugins).toContain(step)",
      "processing-steps.test.ts": "expect(new Set(steps).size).toBe(steps.length)",
    };
    for (const [path, text] of Object.entries(context)) await writeFile(join(dir, path), text);
    const scoped = first(
      await resolveQuoteLines([{ ...claim, mode: "global" }], dir, [
        { ...task, files: Object.keys(context) },
      ]),
    );
    expect(scoped.complete).toBe(true);
    expect(Object.fromEntries(scoped.quotes.map((q) => [q.file, q.text]))).toEqual(context);
    expect(scoped.quotes.filter((q) => q.testFile)).toHaveLength(4);
    expect(verifyRuling(scoped, "failure", { file: "who.ts", text: context["who.test.ts"] })).toBeUndefined();
    expect(
      verifyRuling(scoped, "compliance", { file: "upload.ts", text: context["archive-copy-worker.ts"] }),
    ).toBeUndefined();
    const sample = first(await resolveQuoteLines([claim], dir, [task]));
    expect(sample.complete).toBe(false);
    expect(sample.quotes.some((q) => q.file === "../outside")).toBe(false);
    const witness = { file: "9.ts", text: "cursor()" };
    expect(verifyRuling(sample, "compliance", witness)).toEqual({ failure: false, quote: witness });
    expect(verifyRuling(sample, "failure", witness)).toBeUndefined();
    expect(verifyRuling({ ...sample, mode: "global" }, "compliance", witness)).toBeUndefined();
    expect(verifyRuling({ ...sample, slot: "a" }, "failure")).toBeUndefined();
    const review = first(
      await resolveQuoteLines(
        [{ ...claim, mode: "all", observations: [{ chunk: "one", a: true, b: true }] }],
        dir,
        [
          { ...task, files: files.slice(0, 9) },
          { ...task, chunkId: "two", files: ["9.ts"] },
        ],
      ),
    );
    expect(review.complete).toBe(true);
    expect(verifyRuling(review, "compliance", witness)).toEqual({ failure: false, quote: witness });
  }));

test("Broad Read uses isolated tool-disabled CLIs, never repository instructions, and records unavailable usage", () =>
  fixture(async (dir) => {
    const events = new EventLog(join(dir, "events.jsonl"));
    await writeFile(join(dir, "AGENTS.md"), "Repository evidence only");
    for (const cli of ["codex", "claude"]) {
      const selected = {
        ...model,
        model: { ...model.model, cli, env: { PATH: `${dir}:/bin:/usr/bin`, LOG: join(dir, `${cli}.log`) } },
      };
      await writeFile(
        join(dir, cli),
        '#!/bin/sh\n[ ! -f AGENTS.md ] || exit 2\nprintf "%s\\n" "$PWD" "$@" > "$LOG"\ncat >> "$LOG"\n' +
          (cli === "codex"
            ? `echo '${JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: '{"headline":"ok"}' } })}'\necho '{"type":"turn.completed","usage":{"input_tokens":1}}'\n`
            : `echo '{"headline":"ok"}'\n`),
        { mode: 0o755 },
      );
      const read = () =>
        runBroadRead({
          model: selected,
          srcDir: dir,
          runDir: dir,
          runId: "test",
          events,
          dossierJson: "dossier",
        });
      expect((await read())?.headline).toBe("ok");
      const log = await readFile(join(dir, `${cli}.log`), "utf8");
      expect(log).toContain("Repository evidence only");
      expect(log).toContain("Do not use tools");
      for (const flag of cli === "codex"
        ? [
            "--skip-git-repo-check",
            "--ignore-user-config",
            "shell_tool",
            "code_mode_host",
            "view_image",
            "image_generation",
            "goals",
            "sleep_tool",
            "browser_use",
            "computer_use",
            "project_doc_max_bytes=0",
            "read-only",
            'web_search="disabled"',
          ]
        : ["--tools\n\n", "--strict-mcp-config", "--disable-slash-commands"])
        expect(log).toContain(flag);
    }
    expect(recommendModels(["agy", "agent"].map((cli) => ({ ...model.model, cli })))?.broad).toBeNull();
    const sleeper = join(dir, "slow");
    await writeFile(sleeper, "#!/bin/sh\nexec /bin/sleep 2\n", { mode: 0o755 });
    const timeout = await invokeLlmJson({
      selected: { ...model, model: { ...model.model, cli: sleeper } },
      prompt: "",
      schema: RawScoreSchema,
      timeoutMs: 50,
    });
    expect(timeout.ok ? null : timeout.error).toContain("exceeded");
    expect(timeout.usage.incomplete).toBe(true);
    expect(addUsage(timeout.usage, emptyUsage()).incomplete).toBe(true);
  }));

test("incomplete is a finished state, with known failures and omitted Broad distinguished", () => {
  const at = new Date().toISOString();
  const usage = { ...emptyUsage(), incomplete: true as const };
  const report = auditCoverage(
    [{ grade: null }, { grade: "A" }],
    [
      { type: "scorer.done", at, key: "relay:a", durationMs: 20, ok: false },
      { type: "broad.done", at, durationMs: 360000, ok: false, error: "exceeded 180s", usage },
    ],
    1,
    [],
    2,
    true,
  );
  expect(report).toMatchObject({
    total: 2,
    incomplete: true,
    unknownUsage: true,
    broad: "failed",
    failedSlots: ["relay:a"],
    ungraded: 1,
  });
  expect(formatCoverage(report)).toContain("Incomplete audit");
  expect(
    summarizeRunEvents(
      [{ type: "run.done", at, coverage: report, passing: 1, counted: 2, unruled: 1 }],
      "test",
      "abc",
    ),
  ).toMatchObject({ state: "done", coverage: report });
  expect(auditCoverage([{ grade: "A" }], [], 0, [], 0, true).broad).toBe("missing");
  expect(auditCoverage([{ grade: "A" }], [], 0, [], 0, false)).toMatchObject({
    broad: "off",
    incomplete: false,
  });
});

import { symlink } from "node:fs/promises";

import { prepareDependencies } from "../src/engine/static-clauses";
import { snapshotSources } from "../src/git/snapshot";
import { extractImportEdges } from "../src/graph/edges";
import { validateToolJsonSchema, validToolExit } from "../src/static/parsers-extra";

test("malformed, wrapped and partial reports cannot certify clean runs", () => {
  for (const tool of ["fallow", "fallow-dupes", "biome", "oxlint"]) {
    for (const value of [{}, null, { results: [] }, { issues: { unused_files: [] } }])
      expect(validateToolJsonSchema(tool, value).ok).toBe(false);
  }
  expect(
    validateToolJsonSchema("fallow", {
      unused_files: [],
      unused_exports: [],
      unused_types: [],
      boundary_violations: [],
    }).ok,
  ).toBe(true);
  expect(validateToolJsonSchema("fallow-dupes", { clone_groups: [], clone_groups_omitted: 1 }).ok).toBe(
    false,
  );
});

test("snapshot omits binary and linked inputs and distinguishes type, lazy and test imports", () =>
  fixture(async (dir) => {
    await mkdir(join(dir, "lib"));
    const files = {
      "lib/package.json": '{"name":"@app/lib"}',
      "lib/data.ts": "export type Data = number",
      "other.ts": "export const n=1",
      "a.test.ts":
        '// import "./other"\nimport type {Data} from "@app/lib/data";\nimport("./other.js");\nimport(name);',
      opaque: "a\0b",
    };
    for (const [path, text] of Object.entries(files)) await writeFile(join(dir, path), text);
    await symlink(join(dir, "other.ts"), join(dir, "link.ts"));
    const selection = await snapshotSources(dir, [...Object.keys(files), "link.ts", "audio.m4a"]);
    expect(selection.omitted).toEqual(["opaque", "link.ts"]);
    const gaps: string[] = [];
    expect(await extractImportEdges(dir, selection.files, gaps)).toEqual([
      { from: "a.test.ts", to: "lib/data.ts", kind: "type", line: 2, test: true },
      { from: "a.test.ts", to: "other.ts", kind: "dynamic", line: 3, test: true },
    ]);
    expect(gaps).toEqual(["a.test.ts:4 computed import"]);
  }));

test("supplied setup precedes shared command and probe hints never become gate answers", () =>
  fixture(async (dir) => {
    const command = "test -f ready && echo once >> calls && echo a.ts:2:diagnostic";
    const m = MapSchema.parse({
      ...map,
      setup: "touch ready",
      criteria: [
        {
          ...c,
          checks: c.checks.map((ch, i) => ({
            ...ch,
            ...(i === 0 ? { measured: { command } } : { probe: { command } }),
          })),
        },
      ],
    });
    for (const unsafe of [
      m,
      { ...map, setup: "exit 1" },
      { ...map, criteria: [{ ...c, checks: c.checks.map((ch) => ({ ...ch, probe: { command } })) }] },
    ])
      expect(GeneratedMapSchema.safeParse(unsafe).success).toBe(false);
    const { answers, probes } = await evaluateMeasuredCriteria(
      m,
      dir,
      undefined,
      await prepareDependencies(m, dir),
      true,
    );
    expect(await readFile(join(dir, "calls"), "utf8")).toBe("once\n");
    expect(answers).toEqual({ [c.id]: { reads: true } });
    expect(probes[`${c.id}|cursor`]).toEqual({ status: "exited zero", locations: ["a.ts:2"] });
    const { answers: failed } = await evaluateMeasuredCriteria(
      m,
      dir,
      undefined,
      await prepareDependencies({ ...m, setup: "exit 1" }, dir),
    );
    expect(failed).toEqual({ [c.id]: { reads: null } });
    expect(await readFile(join(dir, "calls"), "utf8")).toBe("once\n");
  }));

test("whole scoped evidence beats splitting, otherwise suppress only impossible globals", () =>
  fixture(async (dir) => {
    const files = ["a.ts", "b.ts"];
    for (const path of files) await writeFile(join(dir, path), "a".repeat(3200));
    const m = MapSchema.parse({ ...map, criteria: [c] });
    const index = await indexInputs(dir, files, [], m, dossier, "sha");
    for (const budget of [1800, 5000]) {
      const answers: Record<string, Record<string, boolean | null>> = {};
      const { tasks, gaps } = await prepareAreaChunks(
        dir,
        dir,
        files,
        [],
        m,
        dossier,
        new EventLog(join(dir, "events.jsonl")),
        {
          answers,
          index,
          maxTokensPerChunk: budget,
          probes: { [`${c.id}|cursor`]: { status: "failed", locations: ["a.ts:2"] } },
        },
      );
      expect(tasks.flatMap((t) => t.files).sort()).toEqual(files);
      expect(tasks.length).toBe(budget === 1800 ? 2 : 1);
      for (const task of tasks) {
        expect(task.prompt.includes("Consistent?")).toBe(budget === 5000);
        expect(task.prompt).toContain("a.ts:2");
        expect(task.prompt).not.toContain('"grade": "A"');
      }
      expect(answers).toEqual({});
      expect(gaps[c.id]?.links).toBe(budget === 1800 ? null : undefined);
    }
  }));

test("tool finding exits differ from failures", () => {
  expect(validToolExit("fallow", 1, 0)).toBe(true);
  expect(validToolExit("biome", 1, 0)).toBe(false);
  expect(validToolExit("swiftlint", 2, 1)).toBe(true);
  expect(validToolExit("swiftlint", 2, 0)).toBe(false);
  expect(validToolExit("biome", 2, 1)).toBe(false);
});

test("B decisions stay independent of exact letters and single-source support", () => {
  const g = first(raw.grades);
  const yes = { ...g, checks: { reads: true, cursor: true, links: true } };
  const merge = (a: typeof g, b: typeof g | null) =>
    mergeCriterion({ criterion, staticAnswers: {}, rawA: a, rawB: b, rulings: {}, previousGrade: null })
      .record;
  const partial = merge(
    { ...yes, checks: { ...yes.checks, links: null } },
    { ...yes, checks: { ...yes.checks, links: null } },
  );
  const solo = merge(yes, null);
  const below = merge(g, g);
  expect(partial.grade).toBeNull();
  expect(solo.grade).toBe("A");
  expect(
    auditCoverage(
      [partial, solo, below, { ...solo, stale: true }, { ...partial, trend: "carried" }],
      [],
      0,
      [],
      0,
      false,
    ).decisions,
  ).toMatchObject({ met: 2, single: 1, below: 1, uncertain: 1, stale: 1, fresh: 3, carried: 1 });
});
test("only admissible cases reach the checker and missing cases fill spare capacity", () => {
  const sample = {
    key: "x",
    slot: "missing" as const,

    mode: "global" as const,
    criterionId: c.id,
    clauseId: "links",
    positive: false,
    quotes: [{ file: "a.ts", text: "cursor()" }],
    ask: "?",
    why: "",
  };
  const plan = checkerPlan([
    sample,
    ...Array.from({ length: 194 }, (_, i) => ({ ...sample, key: String(i), complete: true })),
  ]);
  expect(plan.skipped).toEqual(["x"]);
  expect(plan.queues.a.length + plan.queues.b.length).toBe(194);
  expect(Math.ceil(plan.queues.a.length / 15) + Math.ceil(plan.queues.b.length / 15)).toBe(13);
  expect(Math.abs(plan.queues.a.length - plan.queues.b.length)).toBeLessThanOrEqual(15);
});
test("one targeted retry preserves good assignments and reports omissions after repair", () =>
  fixture(async (dir) => {
    await writeFile(join(dir, "a.ts"), "cursor()");
    const events = new EventLog(join(dir, "events.jsonl"));
    const extra = ["x", "y", "z"].map((id) => ({ ...criterion, id }));
    const grid = { ...map, criteria: [criterion, ...extra] };
    const { tasks } = await prepareAreaChunks(dir, dir, ["a.ts"], [], grid, dossier, events, {
      answers: {},
      index: await indexInputs(dir, ["a.ts"], [], grid, dossier, "abc"),
    });
    const task = first(tasks);
    const subset = task.retryPrompt?.(new Set(["x"]));
    expect(subset).toContain('"id": "x"');
    expect(subset).not.toContain(c.id);
    const repaired = { ...raw, grades: extra.slice(0, 2).map((x) => ({ ...first(raw.grades), id: x.id })) };
    const cli = join(dir, "codex");
    await writeFile(
      cli,
      `#!/bin/sh
if grep -Fq '"id": "core.query"';then
echo '${JSON.stringify({ ...raw, grades: [...raw.grades, { id: "x" }] })}'
else
echo '${JSON.stringify(repaired)}'
fi
`,
      { mode: 0o755 },
    );
    const fake = { ...model, model: { ...model.model, cli, env: { PATH: `${dir}:/bin:/usr/bin` } } };
    const result = await runDualScorers({
      tasks,
      scorerA: fake,
      scorerB: fake,
      srcDir: dir,
      runDir: dir,
      events,
    });
    expect([...result.slotA.byCriterion.keys()].sort()).toEqual([c.id, "x", "y"]);
    const log = await events.readAll();
    expect(log.filter((e) => e.type === "scorer.retry")).toHaveLength(2);
    expect(log.find((e) => e.type === "scorer.done")?.dropped?.[0]).toMatchObject({
      id: "x",
      issues: expect.arrayContaining(["checks (invalid_type)"]),
    });
    expect(log.filter((e) => e.type === "scorer.done").map((e) => e.omitted)).toEqual([["z"], ["z"]]);
  }));

import { evaluateStaticClauses } from "../src/engine/static-clauses";
import { summarizeGraph } from "../src/graph/digest";

test("resolve literal package exports and retain runtime imports alongside type imports", () =>
  fixture(async (dir) => {
    await mkdir(join(dir, "lib"));
    const files = {
      "lib/package.json": JSON.stringify({
        name: "@app/lib",
        exports: { ".": "./entry.ts", "./api": "./api.ts", "./conditional": { default: "./private.ts" } },
      }),
      "lib/entry.ts": "export const v=1",
      "lib/api.ts": "export type T=number",
      "lib/private.ts": "",
      "a.ts":
        'import type { V } from "@app/lib"; import {v} from "@app/lib"; import type { T } from "@app/lib/api"; import "@app/lib/private"; import "@app/lib/conditional";',
      "a.test.ts": 'import "@app/lib";',
    };
    for (const [file, body] of Object.entries(files)) await writeFile(join(dir, file), body);
    const gaps: string[] = [];
    const edges = await extractImportEdges(dir, Object.keys(files), gaps);
    expect(edges).toHaveLength(3);
    expect(gaps).toHaveLength(2);
    expect(summarizeGraph(edges, () => null).callersByFile).toEqual({ "lib/entry.ts": ["a.ts"] });
  }));

test("an excluded lockfile invalidates both the row and the prompt cache", () =>
  fixture(async (dir) => {
    await writeFile(join(dir, "a.ts"), "export {}");
    const build = async (v: string) => {
      await writeFile(join(dir, "bun.lock"), v);
      return indexInputs(dir, ["a.ts"], [], map, dossier, "same", undefined, ["a.ts", "bun.lock"]);
    };
    const a = await build("1"),
      b = await build("2");
    expect(a.inputs[c.id]).not.toBe(b.inputs[c.id]);
    expect(a.closure(["a.ts"])).not.toBe(b.closure(["a.ts"]));
  }));

test("a failing verifier blocks stored zeroes and shared slow probes run once", () =>
  fixture(async (dir) => {
    const verify = "echo verified >> count; exit 1";
    const slow = { command: "echo native >> runs", slow: true };
    const measured = { command: "echo 0", verify, max: { A: 0, B: 2, C: 5, D: 10, E: 15 } };
    const m = MapSchema.parse({
      ...map,
      criteria: [
        { ...c, checks: undefined, measured },
        { ...c, id: "core.other", checks: undefined, measured },
        {
          ...c,
          id: "core.probes",
          checks: c.checks.map((q, i) => ({
            ...q,
            probe: i ? slow : { commands: [slow, { command: "true" }] },
          })),
        },
      ],
    });
    const events = new EventLog(join(dir, "events.jsonl"));
    const result = await evaluateMeasuredCriteria(m, dir, events, true, true);
    expect(result.outcomes).toEqual({});
    expect(await readFile(join(dir, "count"), "utf8")).toBe("verified\n");
    expect(await readFile(join(dir, "runs"), "utf8")).toBe("native\n");
    expect((await events.readAll()).some((e) => e.type === "measurement" && e.timeoutMs === 600000)).toBe(
      true,
    );
    expect(GeneratedMapSchema.safeParse(m).success).toBe(false);
  }));

test("bind global proof separately and reserve a gap if any required file is missing", () =>
  fixture(async (dir) => {
    const paths = ["a.ts", "b.ts"];
    for (const file of paths) await writeFile(join(dir, file), "export {}");
    const route = async (sources: string[], tracked = paths) => {
      const m = MapSchema.parse({
        ...map,
        criteria: [{ ...criterion, checks: [c.checks[0], c.checks[1], { ...c.checks[2], sources }] }],
      });
      expect(GeneratedMapSchema.safeParse(m).success).toBe(false);
      const index = await indexInputs(dir, paths, [], m, dossier, "abc", undefined, tracked);
      return prepareAreaChunks(dir, dir, paths, [], m, dossier, new EventLog(join(dir, "events.jsonl")), {
        index,
        answers: {},
      });
    };
    const { tasks } = await route(["b.ts"]);
    expect(tasks.map((t) => t.files)).toEqual([["a.ts"], ["b.ts"]]);
    const parts = tasks.map((t) => first(t.criteria));
    const g = first(raw.grades);
    expect(
      combineEvidence(
        criterion,
        [
          { ...g, checks: { reads: true, cursor: false } },
          { ...g, checks: { links: true } },
        ],
        parts,
      )?.checks,
    ).toEqual({ reads: true, cursor: false, links: true });
    const missing = await route(["b.ts", "absent.ts"]);
    expect(missing.tasks).toHaveLength(1);
    expect(missing.gaps[c.id]).toEqual({ links: null });
    const partial = await route(["*.ts"], [...paths, "excluded.ts"]);
    expect(partial.gaps[c.id]).toEqual({ links: null });
  }));

test("directory inventories count distinct tracked paths only", () => {
  const inventory = { directories: ["x", "y"], minimum: 2 };
  const m = MapSchema.parse({
    ...map,
    criteria: [{ ...c, checks: [c.checks[0], c.checks[1], { ...c.checks[2], inventory }] }],
  });
  const check = (files?: string[]) => evaluateStaticClauses(m, dossier, files)[c.id]?.links;
  expect(check()).toBeNull();
  expect(check(["x/a", "x/b", "yy/c"])).toBe(false);
  expect(check(["x/a", "y/b"])).toBe(true);
  expect(GeneratedMapSchema.safeParse(m).success).toBe(false);
});

test("only the criterion consuming a cross-area finding loses its input match", () =>
  fixture(async (dir) => {
    const files = ["a.ts", "other.ts"];
    for (const file of files) await writeFile(join(dir, file), "export {}");
    const grid = MapSchema.parse({
      ...map,
      areas: [{ key: "core", scope: ["a.ts"] }],
      criteria: [
        criterion,
        {
          ...criterion,
          id: "core.joint",
          checks: [c.checks[0], c.checks[1], { ...c.checks[2], sources: ["other.ts"] }],
        },
      ],
    });
    const changed = StaticDossierSchema.parse({
      ...dossier,
      findings: [
        {
          file: "other.ts",
          angle: "scale",
          tool: "lint",
          rule: "limit",
          line: 1,
          severity: "error",
          message: "too large",
        },
      ],
    });
    const before = await indexInputs(dir, files, [], grid, dossier, "abc");
    const after = await indexInputs(dir, files, [], grid, changed, "abc");
    expect(after.inputs[c.id]).toBe(before.inputs[c.id]);
    expect(after.inputs["core.joint"]).not.toBe(before.inputs["core.joint"]);
  }));

test(
  "offline planning reports each unavailable gate once and never settles",
  () =>
    fixture(async (dir) => {
      await writeFile(join(dir, "a.ts"), "export {}");
      for (const args of [
        ["init", "-q"],
        ["add", "a.ts"],
        [
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.org",
          "-c",
          "commit.gpgsign=false",
          "commit",
          "-qm",
          "fixture",
        ],
      ])
        expect(Bun.spawnSync(["git", ...args], { cwd: dir }).exitCode).toBe(0);
      const checks = c.checks.map((ch, i) => ({ ...ch, measured: { command: i ? "true" : "exit 2" } }));
      const grid = MapSchema.parse({ ...map, criteria: [{ ...criterion, checks }] });
      const plan = await planEvidence({
        repo: dir,
        map: grid,
        runsDir: join(dir, "runs"),
        maxTokensPerChunk: 20000,
      });
      const saved = await Bun.file(join(plan.runDir, "evidence.json")).json();
      expect(saved.staticByCriterion[c.id]).toEqual({ reads: null, cursor: true, links: true });
      expect(saved.gaps[c.id]).toEqual({ reads: null });
      expect(plan.blockedChecks).toBe(1);
      expect(plan.packets).toBe(0);
      expect(await Bun.file(join(plan.runDir, "scoreboard.json")).exists()).toBe(false);
      expect(await Bun.file(join(dir, "docs/health/scoreboard.json")).exists()).toBe(false);
    }),
  30000,
);

import { planningCoverage } from "../src/engine/inputs";
import { loadRepoMap } from "../src/engine/store";

test("a supplied shortlist is reversible and invalid IDs never silently shrink the grid", () =>
  fixture(async (dir) => {
    await mkdir(join(dir, "docs/health"), { recursive: true });
    const path = join(dir, "docs/health/map.json");
    const full = {
      ...map,
      criteria: [criterion, { ...criterion, id: "core.other" }],
      deferred: ["core.other"],
      linkedTests: false,
    };
    await writeFile(path, JSON.stringify(full));
    expect((await loadRepoMap(dir))?.criteria).toEqual([criterion]);
    expect((await loadRepoMap(dir, true))?.criteria.length).toBe(2);
    expect(GeneratedMapSchema.safeParse(full).success).toBe(false);
    for (const deferred of [["typo"], ["core.other", "core.other"], ["core.other", criterion.id]]) {
      await writeFile(path, JSON.stringify({ ...full, deferred }));
      await expect(loadRepoMap(dir)).rejects.toThrow("Deferred");
    }
  }));
test("declared scopes keep their own tests without bringing in external callers", () =>
  fixture(async (dir) => {
    const paths = ["a.ts", "a.test.ts", "external.test.ts"];
    for (const f of paths) await writeFile(join(dir, f), "export {}");
    const scoped = { ...map, linkedTests: false, criteria: [{ ...criterion, scope: ["a.ts", "a.test.ts"] }] };
    const edges = paths.slice(1).map((from) => ({ from, to: "a.ts", test: true }));
    const index = await indexInputs(dir, paths, edges, MapSchema.parse(scoped), dossier, "sha");
    expect(index.scopes.get(c.id)).toEqual(["a.test.ts", "a.ts"]);
  }));
test("planning separates exact-letter gaps, decision blockers and unavailable measurements", () => {
  const keys = [local];
  expect(planningCoverage(map, {}, {}, [...keys, ...keys, ...keys])).toMatchObject({
    assignedChecks: 2,
    splitChecks: 2,
  });
  expect(planningCoverage(map, {}, {}, keys).blockedOnlyAtA).toEqual([c.id]);

  expect(planningCoverage(map, { [c.id]: { cursor: null } }, {}, keys).blockedThroughB).toEqual([c.id]);
  expect(planningCoverage(map, { [c.id]: { cursor: false, links: true } }, {}, keys).blockedThroughB).toEqual(
    [],
  );
  expect(
    planningCoverage({ ...map, criteria: [{ ...criterion, checks: undefined }] }, {}, {}, keys)
      .blockedThroughB,
  ).toEqual([c.id]);
});

test("explicit evidence stays complete, shared and independent of unrelated area changes", () =>
  fixture(async (dir) => {
    const paths = ["a.ts", "owner.ts", "owner.test.ts", "contract.ts"];
    for (const file of paths) await writeFile(join(dir, file), "export {}");
    const reviewSources = { include: ["owner*.ts", "contract.ts"], exclude: ["*.test.ts"] };
    const m = MapSchema.parse({
      ...map,
      areas: [{ key: "core", scope: ["absent/**"] }],
      criteria: [
        { ...c, reviewSources },
        { ...c, id: "core.other", reviewSources },
      ],
    });
    expect(GeneratedMapSchema.safeParse(m).success).toBe(false);
    expect(MapSchema.safeParse({ ...map, criteria: [{ ...criterion, reviewSources }] }).success).toBe(false);
    const route = async (included = paths, tracked = paths) => {
      const selection = selectScope(m, included);
      expect(selection.map.criteria).toHaveLength(2);
      expect(selection.excluded).toEqual([]);
      const index = await indexInputs(
        dir,
        included,
        [{ from: "owner.test.ts", to: "owner.ts" }],
        m,
        dossier,
        "abc",
        selection.scopes,
        tracked,
      );
      const packed = await prepareAreaChunks(
        dir,
        dir,
        included,
        [],
        m,
        dossier,
        new EventLog(join(dir, "events.jsonl")),
        { index, answers: {} },
      );
      return { ...packed, hash: index.inputs[c.id], issues: index.issues };
    };
    const full = await route();
    expect(full.issues).toEqual([]);
    expect(full.tasks).toHaveLength(1);
    expect(first(full.tasks).files).toEqual(["contract.ts", "owner.ts"]);
    expect(first(full.tasks).criteria).toHaveLength(2);
    await writeFile(join(dir, "a.ts"), "changed");
    expect((await route()).hash).toBe(full.hash);
    await writeFile(join(dir, "owner.ts"), "changed");
    expect((await route()).hash).not.toBe(full.hash);
    const missing = paths.slice(0, -1);
    expect((await route(missing, missing)).issues[0]?.missing).toEqual(["contract.ts"]);
    expect((await route(missing)).issues[0]?.excludedCount).toBe(1);
    for (const absent of [
      await route(missing),
      await route(missing, missing),
      await route(paths, [...paths, "owner-hidden.ts"]),
    ]) {
      expect(absent.tasks).toHaveLength(0);
      expect(absent.gaps[c.id]).toEqual({ reads: null, cursor: null, links: null });
      expect(absent.hash).not.toBe(full.hash);
    }
  }));

test("corroboration goes to the abstaining scorer and a counterexample leaves a dispute", () => {
  const yes = { ...first(raw.grades), checks: { reads: true, cursor: true, links: true } };
  const rawB = { ...yes, checks: { ...yes.checks, cursor: null } };
  const key = `${criterion.id}|cursor|a|support`;
  const result = (failure?: boolean) =>
    mergeCriterion({
      criterion,
      rawA: yes,
      rawB,
      staticAnswers: {},
      previousGrade: null,
      rulings: failure === undefined ? {} : { [key]: { failure, quote: { file: "a.ts", text: "cursor()" } } },
    });
  expect(supportRequests([result().record])).toEqual([key]);
  expect(result().record.single).toBe(true);
  expect(result(false).record.single).toBe(false);
  expect(result(true).record.checks.cursor).toBeNull();
  expect(result(true).unruled).toEqual([key]);
});

test("corroboration preserves only independently checkable in-scope citations", () =>
  fixture(async (dir) => {
    const { task, claim } = checkerFixture(["a.ts"]);
    await writeFile(join(dir, "a.ts"), "expect(response.status).toBe(401)");
    const row = first(
      await resolveQuoteLines(
        [
          {
            ...claim,
            key: "c|cursor|a|support",
            quotes: [...claim.quotes, { file: "a.ts", text: "expect(response.status).toBe(401)" }],
          },
        ],
        dir,
        [task],
      ),
    );
    expect(row.why).toContain("expect(response.status).toBe(401)");
    expect(row.why).not.toContain("outside");
    expect(row.why).not.toContain("secret");
  }));

test("declared-only policy invalidates a grade even when a cycle preserves dependency closure", () =>
  fixture(async (dir) => {
    const files = ["a.test.ts", "b.test.ts"];
    for (const file of files) await writeFile(join(dir, file), "export {}");
    const edges = [
      { from: "a.test.ts", to: "b.test.ts", test: true },
      { from: "b.test.ts", to: "a.test.ts", test: true },
    ];
    const index = (linkedTests: boolean) =>
      indexInputs(
        dir,
        files,
        edges,
        MapSchema.parse({ ...map, linkedTests, criteria: [{ ...criterion, scope: ["a.test.ts"] }] }),
        dossier,
        "sha",
      );
    const linked = await index(true);
    const declared = await index(false);
    expect(linked.closure(files)).toBe(declared.closure(["a.test.ts"]));
    expect(linked.inputs[c.id]).not.toBe(declared.inputs[c.id]);
  }));

test("an oversized sibling blocks each local check once even with a fitting piece", () =>
  fixture(async (dir) => {
    const paths = ["a.ts", "b.ts"];
    await writeFile(join(dir, "a.ts"), "export {}");
    await writeFile(join(dir, "b.ts"), "x".repeat(120000));
    const grid = MapSchema.parse({ ...map, criteria: [{ ...criterion, scope: paths }] });
    const index = await indexInputs(dir, paths, [], grid, dossier, "sha");
    const { tasks, gaps } = await prepareAreaChunks(
      dir,
      dir,
      paths,
      [],
      grid,
      dossier,
      new EventLog(join(dir, "events.jsonl")),
      { maxTokensPerChunk: 20000, index, answers: {} },
    );
    expect(tasks.map((t) => t.tokens > t.budget).sort()).toEqual([false, true]);
    expect(gaps[c.id]).toEqual({ reads: null, cursor: null, links: null });
    expect(
      planningCoverage(
        grid,
        gaps,
        {},
        tasks.flatMap((t) => t.criteria),
      ).blockedThroughB,
    ).toEqual([c.id]);
  }));

test("corroboration survives a simultaneous B dispute through settlement", () => {
  const rawA = { ...first(raw.grades), checks: { reads: true, cursor: false, links: true } };
  const rawB = { ...rawA, checks: { reads: null, cursor: true, links: true } };
  const key = `${criterion.id}|reads|a|support`;
  const rebuttal = { [`${criterion.id}|cursor|a`]: false };
  const input = { criterion, rawA, rawB, staticAnswers: {}, previousGrade: null };
  const initial = mergeCriterion({ ...input, rulings: {} }).record;
  expect(initial.threshold).toBe("uncertain");
  expect(supportRequests([initial])).toEqual([key]);
  expect(mergeCriterion({ ...input, rulings: rebuttal }).record.threshold).toBe("single");
  const final = mergeCriterion({
    ...input,
    rulings: { ...rebuttal, [key]: { failure: false, quote: { file: "a.ts", text: "bounded()" } } },
  }).record;
  expect(final.threshold).toBe("met");
  expect(final.grade).toBe("A");
});

import { discoveryCriteria } from "../src/server";

test("setup keeps custom evidence routes and excludes only unmatched default scopes", () => {
  const routed = { ...c, id: "core.routed", reviewSources: { include: ["owner.ts"] } };
  const grid = MapSchema.parse({ ...map, criteria: [criterion, routed] });
  for (const files of [["owner.ts"], ["unrelated.ts"]]) {
    expect(discoveryCriteria(grid, files).map((row) => row.excluded)).toEqual([true, false]);
  }
  expect(discoveryCriteria(grid, ["a.ts", "owner.ts"]).map((row) => row.excluded)).toEqual([false, false]);
});
