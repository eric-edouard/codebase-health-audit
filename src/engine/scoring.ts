import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CutCandidate } from "../core/broad-schema";
import { mergeCriterion } from "../core/merge";
import { findQuoteLine } from "../core/quotes";
import {
  CheckerRulingsSchema,
  type Criterion,
  DEFAULT_MAX_CHUNK_TOKENS,
  type Quote,
  type RawScore,
  RawScoreSchema,
} from "../core/schemas";
import type { TokenUsage } from "../core/usage";
import type { SelectedModel } from "../discovery/tiers";
import { invokeLlmJson } from "../llm/adapters";
import { clauseStateOf } from "../shared/policy";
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

const CLI_MAX_INPUT_CHARS: Record<string, number> = {
  codex: 1_048_576,
};

/** Compute the chunk token budget dynamically as a safe share of the selected scorers' capacity (never capping 1M models to 200k). */
export function resolveEffectiveChunkBudget(
  scorers: readonly (SelectedModel | undefined)[],
  explicitMaxTokens?: number,
): number {
  if (explicitMaxTokens !== undefined) return explicitMaxTokens;
  const active = scorers.filter((s): s is SelectedModel => Boolean(s));
  if (active.length === 0) return DEFAULT_MAX_CHUNK_TOKENS;
  let budget = Number.POSITIVE_INFINITY;
  for (const s of active) {
    const windowSafe = Math.floor(s.model.contextWindow * 0.75);
    if (windowSafe > 0) budget = Math.min(budget, windowSafe);
    const cliChars = CLI_MAX_INPUT_CHARS[s.model.cli];
    if (cliChars) budget = Math.min(budget, Math.floor((cliChars * 0.85) / 4));
  }
  return Number.isFinite(budget) ? Math.max(20_000, budget) : DEFAULT_MAX_CHUNK_TOKENS;
}

/** Pre-flight check: verify every packed chunk fits every scorer's char limit and context window before spending tokens. */
export function validateChunkPreflight(
  tasks: readonly AreaChunkTask[],
  scorers: readonly SelectedModel[],
): string | null {
  const issues: string[] = [];
  for (const task of tasks) {
    for (const scorer of scorers) {
      const cliMaxChars = CLI_MAX_INPUT_CHARS[scorer.model.cli];
      if (cliMaxChars && task.prompt.length > cliMaxChars) {
        issues.push(
          `${task.chunkId} (${task.prompt.length.toLocaleString()} chars) exceeds ${scorer.model.id} (${scorer.model.cli}) max input of ${cliMaxChars.toLocaleString()} chars`,
        );
      } else if (task.tokens > scorer.model.contextWindow) {
        issues.push(
          `${task.chunkId} (~${task.tokens.toLocaleString()} tokens) exceeds ${scorer.model.id} context window of ${scorer.model.contextWindow.toLocaleString()} tokens`,
        );
      }
    }
  }
  if (issues.length === 0) return null;
  const shown = issues.slice(0, 8).join("; ");
  const more = issues.length > 8 ? ` (+${issues.length - 8} more)` : "";
  return `Pre-flight chunk size check failed before calling LLMs: ${shown}${more}. Lower maxTokensPerChunk or use a larger-context model.`;
}

export interface ScoredSlotData {
  byCriterion: Map<string, RawScore["grades"][number]>;
  defects: RawScore["defects"];
  cuts: CutCandidate[];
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

interface ScorerJob {
  task: AreaChunkTask;
  slot: "a" | "b";
  selected: SelectedModel;
  target: ScoredSlotData;
}

function emitProvisionalCellStates(
  criteria: readonly Criterion[],
  staticByCriterion: Record<string, Record<string, boolean>>,
  slotA: ScoredSlotData,
  slotB: ScoredSlotData,
  slot: "a" | "b",
  model: string,
  events: EventLog,
): void {
  const now = new Date().toISOString();
  for (const criterion of criteria) {
    const rawA = slotA.byCriterion.get(criterion.id) ?? null;
    const rawB = slotB.byCriterion.get(criterion.id) ?? null;
    if (!rawA && !rawB) continue;
    const { record, unruled } = mergeCriterion({
      criterion,
      staticAnswers: staticByCriterion[criterion.id] ?? {},
      rawA,
      rawB,
      rulings: {},
      previousGrade: null,
    });
    const unruledSet = new Set(unruled);
    const provisionalGrade = record.grade ?? record.a?.grade ?? record.b?.grade ?? null;
    const clauses = (criterion.checks ?? []).map((ch) => {
      const disputed =
        unruledSet.has(`${criterion.id}|${ch.id}|a`) || unruledSet.has(`${criterion.id}|${ch.id}|b`);
      const val = record.checks[ch.id] ?? record.a?.answers[ch.id] ?? record.b?.answers[ch.id];
      return {
        id: ch.id,
        tier: ch.grade,
        status: disputed ? ("disputed" as const) : clauseStateOf(val),
      };
    });
    events.emit({
      type: "cell.state",
      at: now,
      area: criterion.area,
      angle: criterion.angle,
      criterionId: criterion.id,
      state: unruled.length > 0 ? "cross-checking" : slot === "a" ? "scorer-a" : "scorer-b",
      provisionalGrade,
      clauses,
      model,
    });
  }
}

async function runSingleScorerJob(
  job: ScorerJob,
  ctx: {
    slotA: ScoredSlotData;
    slotB: ScoredSlotData;
    staticByCriterion: Record<string, Record<string, boolean>>;
    srcDir: string;
    runDir: string;
    events: EventLog;
    onUsage?: (modelId: string, usage: TokenUsage) => void;
  },
): Promise<void> {
  const { events, srcDir, runDir, onUsage } = ctx;
  const key = `${job.task.chunkId}:${job.slot}`;
  events.emit({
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
    events.emit({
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
    cwd: srcDir,
    schema: RawScoreSchema,
    onRetry: (attempt, error) => {
      events.emit({ type: "scorer.retry", at: new Date().toISOString(), key, attempt, error });
    },
  });
  onUsage?.(job.selected.model.id, res.usage);

  if (res.ok) {
    mergeSlotChunk(job.target, res.data);
    emitProvisionalCellStates(
      job.task.criteria,
      ctx.staticByCriterion,
      ctx.slotA,
      ctx.slotB,
      job.slot,
      job.selected.model.id,
      events,
    );
    await writeFile(
      join(runDir, `raw-${job.task.chunkId}-${job.slot}.json`),
      JSON.stringify(res.data, null, 2),
    );
  }
  events.emit({
    type: "scorer.done",
    at: new Date().toISOString(),
    key,
    area: job.task.area,
    slot: job.slot,
    ok: res.ok,
    durationMs: res.durationMs,
    usage: res.usage,
    ...(res.ok ? { gradeCount: res.data.grades.length } : { error: res.error }),
  });
}

/** Run dual-provider scorers in parallel across all area chunks with live cell + scorer events. */
export async function runDualScorers(opts: {
  tasks: readonly AreaChunkTask[];
  scorerA: SelectedModel;
  scorerB: SelectedModel;
  onlySlot?: "a" | "b";
  staticByCriterion?: Record<string, Record<string, boolean>>;
  srcDir: string;
  runDir: string;
  events: EventLog;
  onUsage?: (modelId: string, usage: TokenUsage) => void;
}): Promise<{ slotA: ScoredSlotData; slotB: ScoredSlotData }> {
  const slotA: ScoredSlotData = { byCriterion: new Map(), defects: [], cuts: [] };
  const slotB: ScoredSlotData = { byCriterion: new Map(), defects: [], cuts: [] };

  const jobs = opts.tasks.flatMap((task) => {
    const all: ScorerJob[] = [
      { task, slot: "a", selected: opts.scorerA, target: slotA },
      { task, slot: "b", selected: opts.scorerB, target: slotB },
    ];
    return opts.onlySlot ? all.filter((j) => j.slot === opts.onlySlot) : all;
  });

  await runPool(jobs, 4, (job) =>
    runSingleScorerJob(job, {
      slotA,
      slotB,
      staticByCriterion: opts.staticByCriterion ?? {},
      srcDir: opts.srcDir,
      runDir: opts.runDir,
      events: opts.events,
      onUsage: opts.onUsage,
    }),
  );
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

async function runCheckerBatch(
  job: { key: string; model: SelectedModel; batch: DisputedClaim[] },
  srcDir: string,
  events: EventLog,
  allRulings: Record<string, boolean>,
  onUsage?: (modelId: string, usage: TokenUsage) => void,
): Promise<void> {
  events.emit({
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
    cwd: srcDir,
    schema: CheckerRulingsSchema,
    timeoutMs: 120_000,
  });
  onUsage?.(job.model.model.id, res.usage);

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
  events.emit({
    type: "checker.done",
    at: new Date().toISOString(),
    key: job.key,
    confirmed,
    refuted,
    unruled: job.batch.length - confirmed - refuted,
    durationMs: res.durationMs,
    usage: res.usage,
  });
}

/** Shard disputed claims (<=15 per batch) and route each claim to the OPPOSING provider's model with full quote context. */
export async function runCrossCheckers(opts: {
  claims: readonly DisputedClaim[];
  scorerA: SelectedModel;
  scorerB: SelectedModel;
  srcDir: string;
  events: EventLog;
  onUsage?: (modelId: string, usage: TokenUsage) => void;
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
  await runPool(jobs, 3, (job) => runCheckerBatch(job, opts.srcDir, opts.events, allRulings, opts.onUsage));
  return allRulings;
}
