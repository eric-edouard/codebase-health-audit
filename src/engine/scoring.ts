import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { matchesAnyGlob } from "../core/batches";
import { findQuoteLine } from "../core/quotes";
import {
  type BroadRead,
  BroadReadSchema,
  CheckerRulingsSchema,
  type Criterion,
  type CutCandidate,
  type HealthMap,
  type PonytailMarker,
  type Quote,
  type RawScore,
  RawScoreSchema,
  type StaticDossier,
} from "../core/schemas";
import type { SelectedModel } from "../discovery/tiers";
import { invokeLlmJson } from "../llm/adapters";
import { runPool } from "../static/exec";
import type { EventLog } from "./events";

export interface AreaChunkTask {
  area: string;
  chunkId: string;
  fileCount: number;
  tokens: number;
  prompt: string;
  criteria: Criterion[];
}

export interface ScoredSlotData {
  byCriterion: Map<string, RawScore["grades"][number]>;
  defects: RawScore["defects"];
  cuts: CutCandidate[];
}

const FALLOW_RULES = new Set([
  "boundary-violation",
  "unused-file",
  "unused-export",
  "unused-type",
  "duplicate",
]);

function staticToolForRule(rule: string): string | null {
  if (FALLOW_RULES.has(rule) || rule.startsWith("fallow")) return "fallow";
  if (rule.startsWith("biome")) return "biome";
  if (rule.startsWith("oxlint")) return "oxlint";
  if (rule.startsWith("swiftlint")) return "swiftlint";
  if (rule.startsWith("ruff")) return "ruff";
  return null;
}

/** Deterministically evaluate any clause tied to a staticRule against the static dossier. */
export function evaluateStaticClauses(
  map: HealthMap,
  staticDossier: StaticDossier,
): Record<string, Record<string, boolean>> {
  const scopeByArea = new Map(map.areas.map((a) => [a.key, a.scope]));
  const doneTools = new Set(staticDossier.tools.filter((t) => t.status === "done").map((t) => t.tool));
  const result: Record<string, Record<string, boolean>> = {};

  for (const criterion of map.criteria) {
    const checks = criterion.checks ?? [];
    const scope = scopeByArea.get(criterion.area) ?? [];
    const areaFindings =
      scope.length === 0
        ? staticDossier.findings
        : staticDossier.findings.filter((f) => matchesAnyGlob(f.file, scope));

    const answers: Record<string, boolean> = {};
    for (const check of checks) {
      if (!check.staticRule) continue;
      const rule = check.staticRule;
      const expectedTool = staticToolForRule(rule);
      if (expectedTool && !doneTools.has(expectedTool)) continue;
      const hit = areaFindings.some((f) => f.rule === rule || f.tool === rule || f.rule.includes(rule));
      answers[check.id] = !hit;
    }
    if (Object.keys(answers).length > 0) result[criterion.id] = answers;
  }
  return result;
}

function mergeSlotChunk(target: ScoredSlotData, score: RawScore): void {
  for (const g of score.grades) {
    const existing = target.byCriterion.get(g.id);
    if (!existing) {
      target.byCriterion.set(g.id, g);
    } else {
      const mergedChecks = { ...existing.checks };
      for (const [k, v] of Object.entries(g.checks)) {
        if (v === false || mergedChecks[k] === undefined) mergedChecks[k] = v;
      }
      target.byCriterion.set(g.id, {
        ...existing,
        checks: mergedChecks,
        rows: [...existing.rows, ...g.rows],
      });
    }
  }
  target.defects.push(...score.defects);
  target.cuts.push(...score.cuts);
}

/** Run dual-provider scorers in parallel across all area chunks with live cell + scorer events. */
export async function runDualScorers(opts: {
  tasks: readonly AreaChunkTask[];
  scorerA: SelectedModel;
  scorerB: SelectedModel;
  onlySlot?: "a" | "b";
  srcDir: string;
  runDir: string;
  events: EventLog;
}): Promise<{ slotA: ScoredSlotData; slotB: ScoredSlotData }> {
  const slotA: ScoredSlotData = { byCriterion: new Map(), defects: [], cuts: [] };
  const slotB: ScoredSlotData = { byCriterion: new Map(), defects: [], cuts: [] };

  const jobs = opts.tasks.flatMap((task) => {
    const all = [
      { task, slot: "a" as const, selected: opts.scorerA, target: slotA },
      { task, slot: "b" as const, selected: opts.scorerB, target: slotB },
    ];
    return opts.onlySlot ? all.filter((j) => j.slot === opts.onlySlot) : all;
  });

  await runPool(jobs, 4, async (job) => {
    const key = `${job.task.chunkId}:${job.slot}`;
    opts.events.emit({
      type: "scorer.started",
      at: new Date().toISOString(),
      key,
      area: job.task.area,
      slot: job.slot,
      model: job.selected.model.id,
      fileCount: job.task.fileCount,
      tokens: job.task.tokens,
    });

    for (const c of job.task.criteria) {
      opts.events.emit({
        type: "cell.state",
        at: new Date().toISOString(),
        area: c.area,
        angle: c.angle,
        criterionId: c.id,
        state: job.slot === "a" ? "scorer-a" : "scorer-b",
        model: job.selected.model.id,
      });
    }

    const res = await invokeLlmJson({
      selected: job.selected,
      prompt: job.task.prompt,
      cwd: opts.srcDir,
      schema: RawScoreSchema,
      onRetry: (attempt, error) => {
        opts.events.emit({ type: "scorer.retry", at: new Date().toISOString(), key, attempt, error });
      },
    });

    if (res.ok) {
      mergeSlotChunk(job.target, res.data);
      await writeFile(
        join(opts.runDir, `raw-${job.task.chunkId}-${job.slot}.json`),
        JSON.stringify(res.data, null, 2),
      );
      opts.events.emit({
        type: "scorer.done",
        at: new Date().toISOString(),
        key,
        area: job.task.area,
        slot: job.slot,
        ok: true,
        durationMs: res.durationMs,
        gradeCount: res.data.grades.length,
      });
    } else {
      opts.events.emit({
        type: "scorer.done",
        at: new Date().toISOString(),
        key,
        area: job.task.area,
        slot: job.slot,
        ok: false,
        durationMs: res.durationMs,
        error: res.error,
      });
    }
  });

  return { slotA, slotB };
}

export interface DisputedClaim {
  key: string;
  criterionId: string;
  clauseId: string;
  ask: string;
  slot: "a" | "b";
  why: string;
  quotes: Quote[];
}

async function resolveQuoteLines(claims: readonly DisputedClaim[], srcDir: string): Promise<DisputedClaim[]> {
  const cache = new Map<string, string>();
  const out: DisputedClaim[] = [];
  for (const claim of claims) {
    const quotes: Quote[] = [];
    for (const q of claim.quotes) {
      let content = cache.get(q.file);
      if (content === undefined) {
        content = await readFile(join(srcDir, q.file), "utf8").catch(() => "");
        cache.set(q.file, content);
      }
      const line = q.line ?? (content ? (findQuoteLine(content, q.text) ?? undefined) : undefined);
      quotes.push({ ...q, ...(line ? { line } : {}) });
    }
    out.push({ ...claim, quotes });
  }
  return out;
}

/** Shard disputed claims (<=15 per batch) and route each claim to the OPPOSING provider's model with full quote context. */
export async function runCrossCheckers(opts: {
  claims: readonly DisputedClaim[];
  scorerA: SelectedModel;
  scorerB: SelectedModel;
  srcDir: string;
  events: EventLog;
}): Promise<Record<string, boolean>> {
  if (opts.claims.length === 0) return {};
  if (
    opts.scorerA.model.provider === opts.scorerB.model.provider ||
    opts.scorerA.model.cli === opts.scorerB.model.cli
  ) {
    opts.events.emit({
      type: "phase.changed",
      at: new Date().toISOString(),
      phase: "checking",
      detail: `Skipped cross-check for ${opts.claims.length} disputed clause(s): scorers share provider/CLI (${opts.scorerA.model.cli})`,
    });
    return {};
  }
  const enriched = await resolveQuoteLines(opts.claims, opts.srcDir);

  const jobs: { key: string; model: SelectedModel; batch: DisputedClaim[] }[] = [];
  for (const slot of ["a", "b"] as const) {
    const forSlot = enriched.filter((c) => c.slot === slot);
    const checker = slot === "a" ? opts.scorerB : opts.scorerA;
    for (let i = 0; i < forSlot.length; i += 15) {
      jobs.push({
        key: `check-${slot}-${String(Math.floor(i / 15) + 1).padStart(2, "0")}`,
        model: checker,
        batch: forSlot.slice(i, i + 15),
      });
    }
  }

  const allRulings: Record<string, boolean> = {};
  await runPool(jobs, 3, async (job) => {
    opts.events.emit({
      type: "checker.started",
      at: new Date().toISOString(),
      key: job.key,
      claimCount: job.batch.length,
      model: job.model.model.id,
    });

    const prompt = [
      "You are an independent cross-model checker verifying disputed architecture claims from another model.",
      "Review each claim's clause requirement, reasoning, and verbatim code quotes below.",
      "Return true if the failure is genuinely proven by the quotes, false if refuted or unsupported.",
      'Return strict JSON: { "rulings": { "<key>": true | false } }',
      JSON.stringify(job.batch, null, 2),
    ].join("\n\n");

    const res = await invokeLlmJson({
      selected: job.model,
      prompt,
      cwd: opts.srcDir,
      schema: CheckerRulingsSchema,
      timeoutMs: 120_000,
    });

    let confirmed = 0;
    let refuted = 0;
    if (res.ok) {
      for (const claim of job.batch) {
        if (claim.key in res.data.rulings) {
          const val = Boolean(res.data.rulings[claim.key]);
          allRulings[claim.key] = val;
          if (val) confirmed++;
          else refuted++;
        }
      }
    }
    opts.events.emit({
      type: "checker.done",
      at: new Date().toISOString(),
      key: job.key,
      confirmed,
      refuted,
      unruled: job.batch.length - confirmed - refuted,
      durationMs: res.durationMs,
    });
  });

  return allRulings;
}

/** Deterministically rank cuts biggest-first and compute net line/dependency savings in code. */
export function finalizeBroadRead(raw: BroadRead): BroadRead {
  const byLinesDesc = <T extends { estimatedLines: number; what: string }>(a: T, b: T) =>
    b.estimatedLines - a.estimatedLines || a.what.localeCompare(b.what);
  const cleanCuts = [...raw.cleanCuts].sort(byLinesDesc);
  const needsOwnerDecision = [...raw.needsOwnerDecision].sort(byLinesDesc);
  const cleanLines = cleanCuts.reduce((s, c) => s + c.estimatedLines, 0);
  const cleanDeps = cleanCuts.reduce((s, c) => s + c.estimatedDeps, 0);
  const decLines = needsOwnerDecision.reduce((s, c) => s + c.estimatedLines, 0);
  const decDeps = needsOwnerDecision.reduce((s, c) => s + c.estimatedDeps, 0);
  return {
    ...raw,
    cleanCuts,
    needsOwnerDecision,
    netSavings: {
      cleanLines,
      cleanDeps,
      withDecisionsLines: cleanLines + decLines,
      withDecisionsDeps: cleanDeps + decDeps,
    },
  };
}

async function readDecisionDocs(srcDir: string): Promise<string> {
  const parts: string[] = [];
  for (const rel of ["AGENTS.md", "docs/architecture.md"]) {
    const content = await readFile(join(srcDir, rel), "utf8").catch(() => null);
    if (content?.trim()) parts.push(`### ${rel}\n${content.slice(0, 12_000)}`);
  }
  return parts.join("\n\n");
}

/** Run the top-tier Broad Read over cuts, debt markers, decision docs, and scoreboard (structured JSON). */
export async function runBroadRead(opts: {
  model: SelectedModel;
  srcDir: string;
  runDir: string;
  dossierJson: string;
  cuts?: readonly CutCandidate[];
  markers?: readonly PonytailMarker[];
  events: EventLog;
}): Promise<BroadRead | null> {
  opts.events.emit({ type: "broad.started", at: new Date().toISOString(), model: opts.model.model.id });
  const decisionDocs = await readDecisionDocs(opts.srcDir);
  const prompt = [
    "# Broad Architecture & Simplification Read",
    "Analyze the candidate cuts, ponytail debt markers, repo decision docs, and scoreboard below. Return STRICT JSON matching this exact shape (do NOT compute netSavings; code computes totals and ranking):",
    JSON.stringify(
      {
        headline: "1-sentence executive summary of the codebase's architecture health",
        systemicRisks: [
          { title: "short title", severity: "high|medium|low", areas: ["area"], summary: "why it matters" },
        ],
        topPriorities: [{ title: "highest-leverage fix", why: "impact", batchId: "batch-01 or null" }],
        e2eGaps: [
          { flow: "cross-area flow name", gap: "what breaks or is untested", areas: ["areaA", "areaB"] },
        ],
        cleanCuts: [
          {
            tag: "delete|yagni|shrink|native|stdlib|library",
            what: "what to cut",
            replacement: "nothing, stdlib/native API, shorter form, or maintained library",
            paths: ["src/file.ts"],
            estimatedLines: 80,
            estimatedDeps: 0,
          },
        ],
        needsOwnerDecision: [
          {
            tag: "delete|yagni|shrink|native|stdlib|library",
            what: "cut that reverses a documented decision",
            replacement: "replacement",
            paths: ["src/file.ts"],
            estimatedLines: 120,
            estimatedDeps: 0,
            writtenDecision: "quote or citation from AGENTS.md / docs/architecture.md / file comment",
          },
        ],
        lookedAtAndKept: [{ subject: "dependency or module checked", why: "why it stays" }],
        limits: "honest 1-sentence scope note on what was estimated or not tested",
      },
      null,
      2,
    ),
    "Only place a cut in needsOwnerDecision when it reverses an explicit decision cited in the repo docs or code comments; otherwise put safe cuts in cleanCuts.",
    "",
    `## Area Scorer Cut Candidates (${opts.cuts?.length ?? 0})`,
    JSON.stringify((opts.cuts ?? []).slice(0, 80), null, 2),
    "",
    `## Deterministic ponytail: Debt Markers (${opts.markers?.length ?? 0})`,
    JSON.stringify((opts.markers ?? []).slice(0, 80), null, 2),
    ...(decisionDocs ? ["", "## Repo Decision Docs (for needsOwnerDecision citations)", decisionDocs] : []),
    "",
    "## Pre-packed Audit Scoreboard",
    opts.dossierJson.slice(0, 120_000),
  ].join("\n");

  const res = await invokeLlmJson({
    selected: opts.model,
    prompt,
    cwd: opts.srcDir,
    schema: BroadReadSchema,
    timeoutMs: 180_000,
  });

  opts.events.emit({
    type: "broad.done",
    at: new Date().toISOString(),
    durationMs: res.durationMs,
    ok: res.ok,
    ...(res.ok ? {} : { error: res.error }),
  });

  if (!res.ok) return null;
  const finalized = finalizeBroadRead(res.data);
  await writeFile(join(opts.runDir, "broad.json"), JSON.stringify(finalized, null, 2), "utf8");
  return finalized;
}
