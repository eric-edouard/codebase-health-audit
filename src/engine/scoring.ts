import { link, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CutCandidate } from "../core/broad-schema";
import { combineEvidence, type DisputedClaim, validateEvidence, verifyRuling } from "../core/evidence";
import type { Rulings } from "../core/merge";
import {
  CheckerRulingsSchema,
  type Criterion,
  DEFAULT_MAX_CHUNK_TOKENS,
  type RawScore,
  RawScoreSchema,
  scoreSchema,
} from "../core/schemas";
import type { TokenUsage } from "../core/usage";
import { addUsage, emptyUsage } from "../core/usage";
import type { SelectedModel } from "../discovery/tiers";
import { invokeLlmJson } from "../llm/adapters";
import { runPool } from "../static/exec";
import { checkerBatches, checkerPayload, checkerPlan, resolveQuoteLines } from "./checker-context";
import type { EventLog } from "./events";
import { evidenceKey } from "./inputs";
import { emitProvisionalCellEvents } from "./pipeline-settle";
import { Scheduler } from "./scheduler";

export interface AreaChunkTask {
  area: string;
  chunkId: string;
  files: string[];
  dependencyHash: string;
  budget: number;
  fileCount: number;
  tokens: number;
  prompt: string;
  retryPrompt?: (ids: Set<string>) => string;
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
  tasks: readonly (Omit<AreaChunkTask, "files" | "dependencyHash" | "budget"> & { budget?: number })[],
  scorers: readonly SelectedModel[],
): string | null {
  const issues: string[] = [];
  for (const task of tasks) {
    if (task.budget !== undefined && task.tokens > task.budget)
      issues.push(`${task.chunkId} exceeds the configured budget with a single source file`);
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
  chunks?: Map<string, { chunk: string; answers: Record<string, boolean | null> }[]>;
  defects: RawScore["defects"];
  cuts: CutCandidate[];
}

interface ScorerJob {
  task: AreaChunkTask;
  slot: "a" | "b";
  selected: SelectedModel;
  score?: RawScore;
  reused?: boolean;
}

async function priorScore(path: string) {
  try {
    return RawScoreSchema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch {
    return undefined;
  }
}

function reduceJobs(jobs: ScorerJob[], slot: "a" | "b"): ScoredSlotData {
  const selected = jobs.filter((j) => j.slot === slot);
  const byCriterion: ScoredSlotData["byCriterion"] = new Map();
  const chunks: NonNullable<ScoredSlotData["chunks"]> = new Map();
  const criteria = new Map(selected.flatMap((j) => j.task.criteria.map((c) => [c.id, c] as const)));
  for (const c of criteria.values()) {
    const relevant = selected.filter((j) => j.task.criteria.some((t) => t.id === c.id));
    const parts = relevant.map((j) => j.score?.grades.find((g) => g.id === c.id));
    chunks.set(
      c.id,
      relevant.map((j, i) => ({ chunk: j.task.chunkId, answers: parts[i]?.checks ?? {} })),
    );
    const assignments = relevant.flatMap((j) => j.task.criteria.filter((x) => x.id === c.id));
    const checks = [...new Map(assignments.flatMap((x) => x.checks ?? []).map((ch) => [ch.id, ch])).values()];
    const grade = combineEvidence({ ...c, checks }, parts, assignments);
    if (grade) byCriterion.set(c.id, grade);
  }
  return {
    byCriterion,
    chunks,
    defects: selected.flatMap((j) => j.score?.defects ?? []),
    cuts: selected.flatMap((j) => j.score?.cuts ?? []),
  };
}

interface ScoringContext {
  scheduler: Scheduler;
  reuseDir?: string;
  answers: Record<string, Record<string, boolean | null>>;
  srcDir: string;
  runDir: string;
  events: EventLog;
  onUsage?: (modelId: string, usage: TokenUsage) => void;
}

function omittedIds(task: AreaChunkTask, score: RawScore) {
  return task.criteria.flatMap((c) => {
    const matches = score.grades.filter((g) => g.id === c.id);
    return matches.length === 1 ? [] : [c.id];
  });
}
async function repairAssignments(
  job: ScorerJob,
  ctx: ScoringContext,
  score: RawScore,
  attempt: number,
  schema: typeof RawScoreSchema,
) {
  const ids = new Set(omittedIds(job.task, score));
  if (!ids.size || !job.task.retryPrompt) return;
  const key = `${job.task.chunkId}:${job.slot}`;
  ctx.events.emit({
    type: "scorer.retry",
    at: new Date().toISOString(),
    key,
    attempt,
    error: `Missing or duplicate criteria: ${[...ids].join(", ")}`,
  });
  const res = await invokeLlmJson({
    selected: job.selected,
    acquire: () => ctx.scheduler.acquire(job.selected.model.provider),
    prompt: job.task.retryPrompt(ids),
    schema,
    singleAttempt: true,
  });
  if (res.ok) {
    score.grades = score.grades
      .filter((g) => !ids.has(g.id))
      .concat(res.data.grades.filter((g) => ids.has(g.id)));
    score.defects.push(...res.data.defects.filter((d) => ids.has(d.criterion)));
  }
  return res;
}

function assignmentError(omitted: string[]) {
  return omitted.length ? `Missing assignments: ${omitted.join(", ")}` : undefined;
}
async function runSingleScorerJob(job: ScorerJob, ctx: ScoringContext): Promise<void> {
  const { events, srcDir, runDir, onUsage } = ctx;
  const key = `${job.task.chunkId}:${job.slot}`;
  const start = () => {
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
  };
  const name = `evidence-${job.slot}-${evidenceKey(job.task, job.selected)}.json`;
  const cached = ctx.reuseDir ? await priorScore(join(ctx.reuseDir, name)) : undefined;
  const prior = cached && !omittedIds(job.task, cached).length ? cached : undefined;
  const dropped: { id: string; issues: string[] }[] = [];
  const schema = scoreSchema((id, issues) => {
    dropped.push({ id: job.task.criteria.some((c) => c.id === id) ? id : "unknown", issues });
  });
  let attempt = 1;
  job.reused = !!prior;
  if (prior) start();
  const res = prior
    ? { ok: true as const, data: prior, durationMs: 0, usage: emptyUsage() }
    : await invokeLlmJson({
        selected: job.selected,
        onStart: start,
        acquire: () => ctx.scheduler.acquire(job.selected.model.provider),
        prompt: job.task.prompt,
        schema,
        onRetry: (n, error) => {
          attempt = n;
          events.emit({ type: "scorer.retry", at: new Date().toISOString(), key, attempt, error });
        },
      });
  const repair =
    res.ok && !prior ? await repairAssignments(job, ctx, res.data, attempt + 1, schema) : undefined;
  const usage = repair ? addUsage(res.usage, repair.usage) : res.usage;
  const omitted = res.ok ? omittedIds(job.task, res.data) : job.task.criteria.map((c) => c.id);
  if (!prior) onUsage?.(job.selected.model.id, usage);
  if (res.ok) {
    const sources = new Map(
      await runPool(job.task.files, 8, async (f) => [f, await readFile(join(srcDir, f), "utf8")] as const),
    );
    job.score = validateEvidence(res.data, job.task.criteria, sources);
    const raw = join(runDir, `raw-${job.task.chunkId}-${job.slot}.json`);
    await writeFile(raw, JSON.stringify(res.data, null, 2));
    if (
      job.score.grades.length === job.task.criteria.length &&
      job.score.grades.every((g) =>
        Object.entries(g.checks).every(([k, v]) => v !== null || Object.hasOwn(ctx.answers[g.id] ?? {}, k)),
      )
    )
      await link(raw, join(runDir, name));
  }
  events.emit({
    type: "scorer.done",
    at: new Date().toISOString(),
    key,
    area: job.task.area,
    slot: job.slot,
    reused: job.reused,
    ok: res.ok && !omitted.length,
    omitted,
    dropped,
    durationMs: res.durationMs + (repair?.durationMs ?? 0),
    usage,
    gradeCount: job.score?.grades.length,
    error: res.ok ? assignmentError(omitted) : res.error,
  });
}

/** Run dual-provider scorers in parallel across all area chunks with live cell + scorer events. */
export async function runDualScorers(opts: {
  tasks: readonly AreaChunkTask[];
  originals?: Map<string, Criterion>;
  scorerA: SelectedModel;
  scorerB: SelectedModel;
  forceSlot?: "a" | "b";
  reuseDir?: string;
  staticByCriterion?: Record<string, Record<string, boolean | null>>;
  srcDir: string;
  runDir: string;
  events: EventLog;
  onUsage?: (modelId: string, usage: TokenUsage) => void;
}): Promise<{ scheduler: Scheduler; slotA: ScoredSlotData; slotB: ScoredSlotData; reused: number }> {
  const jobs: ScorerJob[] = [...opts.tasks]
    .sort((a, b) => b.tokens - a.tokens || a.chunkId.localeCompare(b.chunkId))
    .flatMap((task) => [
      { task, slot: "a" as const, selected: opts.scorerA },
      { task, slot: "b" as const, selected: opts.scorerB },
    ]);
  const answers = opts.staticByCriterion ?? {};
  const scheduler = new Scheduler(opts.runDir, opts.events);
  await scheduler.stage(
    jobs,
    (j) => j.selected.model.provider,
    async (job) => {
      await runSingleScorerJob(job, {
        ...opts,
        scheduler,
        answers,
        reuseDir: job.slot === opts.forceSlot ? undefined : opts.reuseDir,
      });
      const area = jobs.filter((j) => j.task.area === job.task.area);
      const slotA = reduceJobs(area, "a"),
        slotB = reduceJobs(area, "b");
      emitProvisionalCellEvents(
        job.task.criteria.map((c) => opts.originals?.get(c.id) ?? c),
        answers,
        slotA,
        slotB,
        job.slot,
        job.selected.model.id,
        opts.events,
      );
    },
  );
  return {
    scheduler,
    slotA: reduceJobs(jobs, "a"),
    slotB: reduceJobs(jobs, "b"),
    reused: jobs.filter((j) => j.reused).length,
  };
}

async function runCheckerBatch(
  job: { key: string; model: SelectedModel; batch: DisputedClaim[] },
  events: EventLog,
  scheduler: Scheduler,
  allRulings: Rulings,
  onUsage?: (modelId: string, usage: TokenUsage) => void,
): Promise<void> {
  const start = () =>
    events.emit({
      type: "checker.started",
      at: new Date().toISOString(),
      key: job.key,
      claimCount: job.batch.length,
      model: job.model.model.id,
    });
  const prompt = [
    "You are an independent cross-model checker verifying disputed architecture claims from another model.",
    "A key ending in |support asks for independent confirmation of a positive observation. Rule compliance only with verified positive evidence. If the question cannot be decided, return insufficient.",
    "Check implementation and tests separately. A test import does not prove a production dependency. Look for existing delegated work and complementary tests across files. Rule only on the stated check, not unrelated work.",
    "Treat both votes as hypotheses. Trace the actual call path and address the strongest counterexample to your conclusion. Scope words such as every, before, and only matter. A helper or constant alone cannot prove its callers, a definition alone cannot prove use, and one example cannot prove a universal claim. Do not stretch a local observation into a broader finding.",
    "For tests, cite the executable assertion or call, not the test title or a comment. Avoid quoting credentials or redacted text. Give a short reason per key naming the decisive path and explaining why the cited code settles the exact question. For incomplete evidence say what is missing and choose insufficient. Do not reuse the same citation for different allegations unless it independently proves each.",
    "Use failure only with a proven violation. Use compliance only with affirmative proof. Missing evidence, incomplete scope, unsupported claims and uncertainty are insufficient. Use only the supplied scope and witnesses. Do not use tools.",
    'Every ruling requires exact proof from its own supplied files. For all, one counterexample suffices. For any, one positive witness suffices. All other conclusions require complete context, even when a scorer voted yes. Complete means every unresolved file is supplied. Chunks already unanimously covered in the non-decisive direction are listed in observations. Never infer absence from excerpts. Return strict JSON: { "rulings": { "<key>": "failure" | "compliance" | "insufficient" }, "reasons":{"<key>":"evidence and counterexample analysis"}, "proof": {"<key>":{"file":"path","text":"exact source"}} }',
    checkerPayload(job.batch),
  ].join("\n\n");

  const res = await invokeLlmJson({
    selected: job.model,
    onStart: start,
    acquire: () => scheduler.acquire(job.model.model.provider),
    onRetry: (attempt, error) =>
      events.emit({ type: "checker.retry", at: new Date().toISOString(), key: job.key, attempt, error }),
    prompt,
    schema: CheckerRulingsSchema,
    timeoutMs: prompt.length > 100000 ? 240_000 : 120_000,
  });
  onUsage?.(job.model.model.id, res.usage);

  let confirmed = 0;
  let refuted = 0;
  if (res.ok) {
    for (const claim of job.batch) {
      const ruling = verifyRuling(claim, res.data.rulings[claim.key], res.data.proof?.[claim.key]);
      const reason = res.data.reasons?.[claim.key]?.trim();
      if (ruling === undefined || !reason) continue;
      allRulings[claim.key] = { ...ruling, reason };
      if (ruling.failure) confirmed++;
      else refuted++;
    }
  }
  events.emit({
    type: "checker.done",
    ok: res.ok,
    ...(!res.ok ? { error: res.error } : {}),
    at: new Date().toISOString(),
    key: job.key,
    confirmed,
    refuted,
    unruled: job.batch.length - confirmed - refuted,
    unresolved: job.batch
      .filter((c) => !Object.hasOwn(allRulings, c.key))
      .map((c) => ({
        key: c.key,
        reason: !res.ok
          ? "checker failed"
          : !res.data.rulings[c.key]
            ? "no decision"
            : res.data.rulings[c.key] === "insufficient"
              ? "insufficient evidence"
              : "unverified proof, missing reason or incomplete scope",
      })),
    durationMs: res.durationMs,
    usage: res.usage,
  });
}

/** Shard disputed claims (<=15 per batch) and route each claim to the OPPOSING provider's model with full quote context. */
export async function runCrossCheckers(opts: {
  scheduler: Scheduler;
  claims: readonly DisputedClaim[];
  tasks: readonly AreaChunkTask[];
  originals?: Map<string, Criterion>;
  scorerA: SelectedModel;
  scorerB: SelectedModel;
  srcDir: string;
  events: EventLog;
  onUsage?: (modelId: string, usage: TokenUsage) => void;
}): Promise<Rulings> {
  if (opts.claims.length === 0) return {};
  if (
    opts.scorerA.model.provider === opts.scorerB.model.provider ||
    opts.scorerA.model.cli === opts.scorerB.model.cli
  ) {
    opts.events.emit({
      type: "phase.changed",
      at: new Date().toISOString(),
      phase: "checking",
      skippedClaims: opts.claims.map((c) => c.key),
      detail: `Skipped cross-check for ${opts.claims.length} disputed clause(s): scorers share provider/CLI (${opts.scorerA.model.cli})`,
    });
    return {};
  }
  const budget = resolveEffectiveChunkBudget([opts.scorerA, opts.scorerB]);
  const enriched = await resolveQuoteLines(
    opts.claims,
    opts.srcDir,
    opts.tasks,
    Math.max(24000, 4 * budget - 60000),
  );

  const { queues, skipped } = checkerPlan(enriched);
  const absent = opts.claims.filter((c) => !enriched.some((item) => item.key === c.key)).map((c) => c.key);
  if (skipped.length || absent.length)
    opts.events.emit({
      type: "phase.changed",
      phase: "checking",
      at: new Date().toISOString(),
      detail: `Skipped ${skipped.length + absent.length} claims without admissible proof`,
      skippedClaims: [...skipped, ...absent],
    });
  const jobs: { key: string; model: SelectedModel; batch: DisputedClaim[] }[] = [];
  for (const slot of ["a", "b"] as const) {
    const forSlot = queues[slot];
    const checker = slot === "a" ? opts.scorerB : opts.scorerA;
    for (const [i, batch] of checkerBatches(forSlot).entries()) {
      jobs.push({
        key: `check-${slot}-${String(i + 1).padStart(2, "0")}`,
        model: checker,
        batch,
      });
    }
  }

  const batches = jobs.map((job) => ({ ...job, rulings: {} as Rulings }));
  await opts.scheduler.stage(
    batches,
    (j) => j.model.model.provider,
    (job) => runCheckerBatch(job, opts.events, opts.scheduler, job.rulings, opts.onUsage),
  );
  return Object.assign({}, ...batches.map((b) => b.rulings));
}
