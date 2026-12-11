import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { matchesAnyGlob } from "../core/batches";
import {
  CheckerRulingsSchema,
  type Criterion,
  type HealthMap,
  type RawScore,
  RawScoreSchema,
  type StaticDossier,
} from "../core/schemas";
import type { SelectedModel } from "../discovery/tiers";
import { invokeLlm, invokeLlmJson } from "../llm/adapters";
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
  wheels: RawScore["wheels"];
}

/** Deterministically evaluate any clause tied to a staticRule against the static dossier. */
export function evaluateStaticClauses(
  map: HealthMap,
  staticDossier: StaticDossier,
): Record<string, Record<string, boolean>> {
  const scopeByArea = new Map(map.areas.map((a) => [a.key, a.scope]));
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
  target.wheels.push(...score.wheels);
}

/** Run dual-provider scorers in parallel across all area chunks with live cell + scorer events. */
export async function runDualScorers(opts: {
  tasks: readonly AreaChunkTask[];
  scorerA: SelectedModel;
  scorerB: SelectedModel;
  srcDir: string;
  runDir: string;
  events: EventLog;
}): Promise<{ slotA: ScoredSlotData; slotB: ScoredSlotData }> {
  const slotA: ScoredSlotData = { byCriterion: new Map(), defects: [], wheels: [] };
  const slotB: ScoredSlotData = { byCriterion: new Map(), defects: [], wheels: [] };

  const jobs = opts.tasks.flatMap((task) => [
    { task, slot: "a" as const, selected: opts.scorerA, target: slotA },
    { task, slot: "b" as const, selected: opts.scorerB, target: slotB },
  ]);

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

/** Shard disputed claims (<=15 per batch) and run cross-provider checker rulings. */
export async function runCrossCheckers(opts: {
  disputedKeys: readonly string[];
  checkerModel: SelectedModel;
  srcDir: string;
  events: EventLog;
}): Promise<Record<string, boolean>> {
  if (opts.disputedKeys.length === 0) return {};
  const batchSize = 15;
  const batches: string[][] = [];
  for (let i = 0; i < opts.disputedKeys.length; i += batchSize) {
    batches.push(opts.disputedKeys.slice(i, i + batchSize));
  }

  const allRulings: Record<string, boolean> = {};
  await runPool(batches, 3, async (batch, idx) => {
    const key = `check-${String(idx + 1).padStart(2, "0")}`;
    opts.events.emit({
      type: "checker.started",
      at: new Date().toISOString(),
      key,
      claimCount: batch.length,
      model: opts.checkerModel.model.id,
    });

    const prompt = [
      "You are an independent cross-model checker verifying disputed architecture claims.",
      "For each claim key `<criterionId>|<clauseId>|<slot>`, return true if the failure is confirmed, false if refuted.",
      'Return strict JSON: { "rulings": { "<key>": true | false } }',
      JSON.stringify(batch, null, 2),
    ].join("\n\n");

    const res = await invokeLlmJson({
      selected: opts.checkerModel,
      prompt,
      cwd: opts.srcDir,
      schema: CheckerRulingsSchema,
      timeoutMs: 120_000,
    });

    let confirmed = 0;
    let refuted = 0;
    if (res.ok) {
      for (const k of batch) {
        if (k in res.data.rulings) {
          const val = Boolean(res.data.rulings[k]);
          allRulings[k] = val;
          if (val) confirmed++;
          else refuted++;
        }
      }
    }
    opts.events.emit({
      type: "checker.done",
      at: new Date().toISOString(),
      key,
      confirmed,
      refuted,
      unruled: batch.length - confirmed - refuted,
      durationMs: res.durationMs,
    });
  });

  return allRulings;
}

/** Run the top-tier Broad Read over the pre-packed scoreboard + static + graph summary. */
export async function runBroadRead(opts: {
  model: SelectedModel;
  srcDir: string;
  runDir: string;
  dossierJson: string;
  events: EventLog;
}): Promise<string | null> {
  opts.events.emit({ type: "broad.started", at: new Date().toISOString(), model: opts.model.model.id });
  const prompt = [
    "# Broad Architecture Read",
    "Write a concise, high-signal executive summary (Markdown) of the codebase health audit below:",
    "1. Biggest systemic risks (security, reliability, cross-area coupling).",
    "2. Highest-leverage fix batches to tackle first.",
    "3. Cross-area E2E flow gaps or blind spots.",
    "",
    "## Pre-packed Audit Dossier",
    opts.dossierJson.slice(0, 120_000),
  ].join("\n");

  const res = await invokeLlm({
    selected: opts.model,
    prompt,
    cwd: opts.srcDir,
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
  await writeFile(join(opts.runDir, "broad.md"), res.text, "utf8");
  return res.text;
}
