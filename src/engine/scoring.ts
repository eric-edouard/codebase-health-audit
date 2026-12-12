import { link, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CutCandidate } from "../core/broad-schema";
import { combineEvidence, validateEvidence } from "../core/evidence";
import type { Rulings } from "../core/merge";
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
import { emptyUsage } from "../core/usage";
import type { SelectedModel } from "../discovery/tiers";
import { invokeLlmJson } from "../llm/adapters";
import { runPool } from "../static/exec";
import type { EventLog } from "./events";
import { digest } from "./inputs";
import { emitProvisionalCellEvents } from "./pipeline-settle";

export interface AreaChunkTask {
  area: string;
  chunkId: string;
  files: string[];
  dependencyHash: string;
  budget: number;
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

export function evidenceKey(task: AreaChunkTask, selected: SelectedModel) {
  const { model, effort } = selected;
  return digest([
    model.provider,
    model.cli,
    model.id,
    model.cliModel,
    effort,
    task.dependencyHash,
    task.criteria,
    task.prompt,
  ]);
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
  const criteria = new Map(selected.flatMap((j) => j.task.criteria.map((c) => [c.id, c] as const)));
  for (const c of criteria.values()) {
    const relevant = selected.filter((j) => j.task.criteria.some((t) => t.id === c.id));
    const grade = combineEvidence(
      c,
      relevant.map((j) => j.score?.grades.find((g) => g.id === c.id)),
    );
    if (grade) byCriterion.set(c.id, grade);
  }
  return {
    byCriterion,
    defects: selected.flatMap((j) => j.score?.defects ?? []),
    cuts: selected.flatMap((j) => j.score?.cuts ?? []),
  };
}

async function runSingleScorerJob(
  job: ScorerJob,
  ctx: {
    reuseDir?: string;
    answers: Record<string, Record<string, boolean | null>>;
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

  const name = `evidence-${job.slot}-${evidenceKey(job.task, job.selected)}.json`;
  const prior = ctx.reuseDir ? await priorScore(join(ctx.reuseDir, name)) : undefined;
  job.reused = !!prior;
  const res = prior
    ? { ok: true as const, data: prior, durationMs: 0, usage: emptyUsage() }
    : await invokeLlmJson({
        selected: job.selected,
        prompt: job.task.prompt,
        cwd: srcDir,
        schema: RawScoreSchema,
        onRetry: (attempt, error) => {
          events.emit({ type: "scorer.retry", at: new Date().toISOString(), key, attempt, error });
        },
      });
  if (!prior) onUsage?.(job.selected.model.id, res.usage);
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
  forceSlot?: "a" | "b";
  reuseDir?: string;
  staticByCriterion?: Record<string, Record<string, boolean | null>>;
  srcDir: string;
  runDir: string;
  events: EventLog;
  onUsage?: (modelId: string, usage: TokenUsage) => void;
}): Promise<{ slotA: ScoredSlotData; slotB: ScoredSlotData; reused: number }> {
  const jobs: ScorerJob[] = [...opts.tasks]
    .sort((a, b) => b.tokens - a.tokens || a.chunkId.localeCompare(b.chunkId))
    .flatMap((task) => [
      { task, slot: "a" as const, selected: opts.scorerA },
      { task, slot: "b" as const, selected: opts.scorerB },
    ]);
  const answers = opts.staticByCriterion ?? {};
  await runPool(jobs, 4, async (job) => {
    await runSingleScorerJob(job, {
      ...opts,
      answers,
      reuseDir: job.slot === opts.forceSlot ? undefined : opts.reuseDir,
    });
    const area = jobs.filter((j) => j.task.area === job.task.area);
    const slotA = reduceJobs(area, "a"),
      slotB = reduceJobs(area, "b");
    emitProvisionalCellEvents(
      job.task.criteria,
      answers,
      slotA,
      slotB,
      job.slot,
      job.selected.model.id,
      opts.events,
    );
  });
  return {
    slotA: reduceJobs(jobs, "a"),
    slotB: reduceJobs(jobs, "b"),
    reused: jobs.filter((j) => j.reused).length,
  };
}

export interface DisputedClaim {
  key: string;
  criterionId: string;
  clauseId: string;
  ask: string;
  slot: "a" | "b";
  why: string;
  quotes: (Quote & { verdict?: string })[];
  missing: boolean;
  positive: boolean;
  mode: string;
  complete?: boolean;
}

async function resolveQuoteLines(
  claims: readonly DisputedClaim[],
  srcDir: string,
  tasks: readonly AreaChunkTask[],
): Promise<DisputedClaim[]> {
  const cache = new Map<string, string>();
  async function context(claim: DisputedClaim) {
    const quotes: Quote[] = [];
    for (const q of claim.quotes) {
      let content = cache.get(q.file);
      if (content === undefined) {
        content = await readFile(join(srcDir, q.file), "utf8").catch(() => "");
        cache.set(q.file, content);
      }
      const line = q.line ?? (content ? (findQuoteLine(content, q.text) ?? undefined) : undefined);
      if (line)
        quotes.push({
          ...q,
          line,
          text: content
            .split("\n")
            .slice(Math.max(0, line - 4), line + 3)
            .join("\n")
            .slice(0, 2000),
        });
    }
    return quotes;
  }
  async function sample(files: string[], claim: DisputedClaim, quotes: Quote[]) {
    const terms = claim.ask.toLowerCase().match(/[a-z]{5,}/g) ?? [];
    const rank = (path: string) => terms.filter((term) => path.toLowerCase().includes(term)).length;
    let complete = files.length <= 3;
    for (const file of files.sort((a, b) => rank(b) - rank(a)).slice(0, 3)) {
      const content = await readFile(join(srcDir, file), "utf8");
      if (content.length > 2000) complete = false;
      quotes.push({ file, text: content.slice(0, 2000) });
    }
    return complete;
  }
  const out: DisputedClaim[] = [];
  for (const claim of claims) {
    const quotes = await context(claim);
    let complete = false;
    if (claim.missing && claim.mode === "global") {
      const chunks = tasks.filter((t) => t.criteria.some((c) => c.id === claim.criterionId));
      complete = chunks.every((t) => quotes.some((q) => t.files.includes(q.file)));
    }
    if (claim.missing && !quotes.length) {
      const files = tasks
        .filter((t) => t.criteria.some((c) => c.id === claim.criterionId))
        .flatMap((t) => t.files);
      if (!files.length) continue;
      complete = await sample(files, claim, quotes);
    }
    if (quotes.length) out.push({ ...claim, quotes, complete });
  }
  return out;
}

export function verifyRuling(claim: DisputedClaim, decision: string | undefined, quote?: Quote) {
  if (decision !== "failure" && decision !== "compliance") return;
  const failure = decision === "failure";
  if (!claim.missing) return failure || claim.positive ? failure : undefined;
  if (!quote || !claim.quotes.some((q) => q.file === quote.file && findQuoteLine(q.text, quote.text))) return;
  const decisive = (claim.mode === "all" && failure) || (claim.mode === "any" && !failure);
  if (claim.complete || decisive) return { failure, quote: { file: quote.file, text: quote.text } };
}

async function runCheckerBatch(
  job: { key: string; model: SelectedModel; batch: DisputedClaim[] },
  srcDir: string,
  events: EventLog,
  allRulings: Rulings,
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
    "Use failure only with a proven violation. Use compliance only with affirmative proof. Missing evidence, incomplete scope, unsupported claims and uncertainty are insufficient. For missing checks combine all supplied observations, never infer global compliance from a sample. Do not use tools.",
    'For missing checks provide a verbatim witness from supplied context. Return strict JSON: { "rulings": { "<key>": "failure" | "compliance" | "insufficient" }, "proof": {"<key>":{"file":"path","text":"exact source"}} }',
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
      const ruling = verifyRuling(claim, res.data.rulings[claim.key], res.data.proof?.[claim.key]);
      if (ruling === undefined) continue;
      allRulings[claim.key] = ruling;
      if (typeof ruling === "boolean" ? ruling : ruling.failure) confirmed++;
      else refuted++;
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
  tasks: readonly AreaChunkTask[];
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
      detail: `Skipped cross-check for ${opts.claims.length} disputed clause(s): scorers share provider/CLI (${opts.scorerA.model.cli})`,
    });
    return {};
  }
  const enriched = await resolveQuoteLines(opts.claims, opts.srcDir, opts.tasks);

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

  const allRulings: Rulings = {};
  await runPool(jobs, 3, (job) => runCheckerBatch(job, opts.srcDir, opts.events, allRulings, opts.onUsage));
  return allRulings;
}
