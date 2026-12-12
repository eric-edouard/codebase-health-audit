import { describe, expect, test } from "bun:test";
import { buildFixPackets } from "../src/core/batches";
import { AuditEventSchema } from "../src/core/events-schema";
import { allFailingClauses, areaPassRatio, criterionHash, ladder, worstGrade } from "../src/core/ladder";
import { mergeCriterion } from "../src/core/merge";
import { dedupeQuotes, extractQuotesByClause, findQuoteLine } from "../src/core/quotes";
import type { Criterion } from "../src/core/schemas";
import { matchesAnyGlob } from "../src/core/scope";
import { estimateCostUsd } from "../src/core/usage";
import { formatFixPacketMarkdown } from "../src/shared/policy";

const LABELS = { A: "best", B: "pass", C: "partial", D: "missing", E: "absent" } as const;
const CHECKS = [
  { id: "d", grade: "D" as const, ask: "Is D true?" },
  { id: "c", grade: "C" as const, ask: "Is C true?" },
  { id: "b", grade: "B" as const, ask: "Is B true?" },
  { id: "a", grade: "A" as const, ask: "Is A true?" },
];

const CRIT: Criterion = {
  id: "core.scale.reads",
  area: "core",
  angle: "scale",
  question: "Are reads bounded?",
  labels: LABELS,
  checks: CHECKS,
};

describe("core/ladder", () => {
  test("walks D->C->B->A and stops one letter below lowest failing tier", () => {
    expect(ladder(CHECKS, { d: true, c: true, b: true, a: true })).toBe("A");
    expect(ladder(CHECKS, { d: true, c: true, b: true, a: false })).toBe("B");
    expect(ladder(CHECKS, { d: true, c: true, b: false, a: true })).toBe("C");
    expect(ladder(CHECKS, { d: true, c: false, b: true, a: true })).toBe("D");
    expect(ladder(CHECKS, { d: false, c: true, b: true, a: true })).toBe("E");
    expect(ladder(CHECKS, { d: true, c: null, b: false, a: true })).toBeNull();
  });

  test("surfaces all failing clauses across tiers, not just lowest", () => {
    const failed = allFailingClauses(CHECKS, { d: false, c: true, b: false, a: false });
    expect(failed.map((c) => c.id)).toEqual(["d", "b", "a"]);
  });

  test("computes area pass ratio alongside worst grade and excludes simplicity", () => {
    expect(worstGrade(["A", "B", "D"])).toBe("D");
    expect(worstGrade(["A", null])).toBeNull();
    const ratio = areaPassRatio([
      { grade: "A", counted: true },
      { grade: "B", counted: true },
      { grade: "E", counted: true },
      { grade: "E", counted: false },
    ]);
    expect(ratio).toEqual({ worst: "E", passing: 2, counted: 3 });
  });

  test("keeps criterionHash stable across probe tweaks", () => {
    const withProbe: Criterion = {
      ...CRIT,
      checks: CHECKS.map((c, i) => (i === 0 ? { ...c, probe: { command: "rg foo" } } : c)),
    };
    expect(criterionHash(CRIT)).toBe(criterionHash(withProbe));
  });
});

describe("core/quotes", () => {
  test("finds quote line whitespace-insensitively and preserves ALL problem quotes per clause", () => {
    const src = "const x = 1;\nfunction   readAll(\n  store: Store\n) {\n  return store.all();\n}\n";
    expect(findQuoteLine(src, "function readAll( store: Store )")).toBe(2);
    expect(findQuoteLine(src, "not there")).toBeNull();

    const quotes = extractQuotesByClause([
      { file: "a.ts", verdict: "problem", clause: "b", text: "readAll()" },
      { file: "b.ts", verdict: "problem", clause: "b", text: "loadEveryRow()" },
      { file: "a.ts", verdict: "problem", clause: "b", text: "readAll()" },
      { file: "c.ts", verdict: "fine" },
    ]);
    expect(quotes.b).toHaveLength(2);
    expect(quotes.b?.map((q) => q.file)).toEqual(["a.ts", "b.ts"]);
  });
});

describe("core/merge & batches", () => {
  test("scope globs match nested files under **", () => {
    expect(matchesAnyGlob("src/a/b.ts", ["src/**"])).toBe(true);
    expect(matchesAnyGlob("lib/a.ts", ["src/**"])).toBe(false);
  });

  test("settles lone false via checker ruling and flags lone pass with single: true", () => {
    const rawA = {
      id: CRIT.id,
      checks: { d: true, c: true, b: false, a: true },
      rows: [
        { file: "src/x.ts", verdict: "problem" as const, clause: "b", text: "readAll()" },
        { file: "src/y.ts", verdict: "problem" as const, clause: "b", text: "scanAll()" },
      ],
      why: "two unbounded reads",
      fix: "add limit",
    };
    const rawB = {
      id: CRIT.id,
      checks: { d: true, c: true, b: true, a: true },
      rows: [{ file: "src/x.ts", verdict: "fine" as const }],
      why: "looks ok",
      fix: "",
    };

    const confirmed = mergeCriterion({
      criterion: CRIT,
      staticAnswers: {},
      rawA,
      rawB,
      rulings: { "core.scale.reads|b|a": true },
      previousGrade: "D",
    });
    expect(confirmed.record.grade).toBe("C");
    expect(confirmed.record.trend).toBe("better");
    expect(confirmed.record.disputed).toBe(true);
    expect(confirmed.record.quotesByClause.b).toHaveLength(2);

    const lonePass = mergeCriterion({
      criterion: CRIT,
      staticAnswers: {},
      rawA: rawB,
      rawB: null,
      rulings: {},
      previousGrade: null,
    });
    expect(lonePass.record.grade).toBe("A");
    expect(lonePass.record.single).toBe(true);
  });

  test("groups shared non-hub files into 1-PR Fix Packets with all quotes & callers", () => {
    const c1 = mergeCriterion({
      criterion: CRIT,
      staticAnswers: {},
      rawA: {
        id: CRIT.id,
        checks: { d: false, c: true, b: false, a: true },
        rows: [
          { file: "src/a.ts", verdict: "problem", clause: "d", text: "all()" },
          { file: "src/b.ts", verdict: "problem", clause: "b", text: "noLimit()" },
        ],
        why: "bad",
        fix: "fix",
      },
      rawB: {
        id: CRIT.id,
        checks: { d: false, c: true, b: false, a: true },
        rows: [
          { file: "src/a.ts", verdict: "problem", clause: "d", text: "all()" },
          { file: "src/b.ts", verdict: "problem", clause: "b", text: "noLimit()" },
        ],
        why: "bad",
        fix: "fix",
      },
      rulings: {},
      previousGrade: null,
    }).record;

    const packets = buildFixPackets(
      [c1],
      ["docs/glossary.md"],
      { "src/a.ts": ["src/cli.ts"] },
      { [CRIT.id]: ["bun test"] },
    );
    expect(packets).toHaveLength(1);
    expect(packets[0]?.files).toEqual(["src/a.ts", "src/b.ts"]);
    expect(packets[0]?.callers).toEqual(["src/cli.ts"]);
    expect(packets[0]?.failingClauses.map((f) => f.clause)).toEqual(["d", "b"]);
    const first = packets[0];
    expect(first).toBeDefined();
    if (!first) return;
    const md = formatFixPacketMarkdown(first);
    expect(md).toContain("src/cli.ts");
    expect(md).toContain("bun test");

    // Overlapping second criterion in the same area merges into 1 packet deterministically
    const c2 = { ...c1, id: "api-modularity", angle: "modularity" };
    const merged = buildFixPackets([c2, c1], ["docs/glossary.md"]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.criteria).toEqual(["api-modularity", CRIT.id]);
    expect(merged[0]?.id).toBe("batch-01");
  });
});

describe("core/quotes edge cases", () => {
  test("findQuoteLine handles CRLF and empty snippets cleanly", () => {
    expect(findQuoteLine("const a = 1;\r\nconst b = 2;\r\n", "const b = 2;")).toBe(2);
    expect(findQuoteLine("const a = 1;\n", "   ")).toBeNull();
  });

  test("dedupeQuotes preserves lowest line, criterionHash is order-independent, and prototype keys are ignored", () => {
    const deduped = dedupeQuotes([
      { file: "a.ts", text: "const  x = 1", line: 20 },
      { file: "a.ts", text: "const x = 1", line: 5 },
      { file: "a.ts", text: "const  x = 1" },
    ]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0]?.line).toBe(5);

    const quotes = extractQuotesByClause([
      { file: "a.ts", verdict: "problem", clause: "__proto__", text: "bad" },
      { file: "a.ts", verdict: "problem", clause: "constructor", text: "bad" },
      { file: "a.ts", verdict: "problem", clause: "valid", text: "ok" },
    ]);
    expect(Object.keys(quotes)).toEqual(["valid"]);

    const base: Criterion = {
      id: "core-test",
      area: "core",
      angle: "structure",
      question: "Q",
      labels: { ...LABELS },
      checks: [...CHECKS],
    };
    expect(criterionHash({ ...base, checks: [...CHECKS].reverse() })).toBe(criterionHash(base));
    expect(AuditEventSchema.safeParse({ type: "run.failed", at: "", error: "x" }).success).toBe(false);
    expect(
      estimateCostUsd("claude-opus-5-5", {
        inputTokens: 1_000_000,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
      }),
    ).toBe(15);

    const unruled = mergeCriterion({
      criterion: base,
      staticAnswers: {},
      rawA: {
        id: "core-test",
        checks: { d: true, c: true, b: false, a: true },
        rows: [{ file: "src/a.ts", verdict: "problem", clause: "b", text: "bad()" }],
        why: "b fails",
        fix: "fix",
      },
      rawB: {
        id: "core-test",
        checks: { d: true, c: true, b: true, a: true },
        rows: [],
        why: "ok",
        fix: "",
      },
      rulings: {},
      previousGrade: null,
    });
    expect(unruled.unruled).toEqual(["core-test|b|a"]);
    expect(unruled.record.grade).toBeNull();
  });
});
