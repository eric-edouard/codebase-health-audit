import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CutCandidate } from "../core/broad-schema";
import { auditCoverage, type Coverage, explainGaps, formatCoverage } from "../core/coverage";
import { applyCriterionLineage } from "../core/lineage";
import type { MeasuredOutcome, Rulings } from "../core/merge";
import { supportRequests } from "../core/merge";
import { type HealthMap, implicitModeCount, type PonytailMarker, type StaticDossier } from "../core/schemas";
import type { MergedCriterion, StoredScoreboard } from "../core/scoreboard-schema";
import { summarizeRunUsage, type TokenUsage } from "../core/usage";
import type { SelectedModel } from "../discovery/tiers";
import {
  createWorktreeSnapshot,
  listTrackedFiles,
  removeWorktreeSnapshot,
  resolveCommitUrl,
  resolveHeadSha,
  snapshotSources,
} from "../git/snapshot";
import { requireIsolatedLogin } from "../llm/adapters";
import { requireBroadSupport, runBroadRead } from "./broad";
import { EventLog } from "./events";
import { EVIDENCE_VERSION, indexInputs, planningCoverage, selectScope } from "./inputs";
import { generateAutoMap } from "./mapper";
import { filterMapScope, prepareAreaChunks, runStaticAndGraph } from "./pipeline-chunks";
import {
  assembleScoreboard,
  buildDisputedClaims,
  carryForwardUntouched,
  dedupeCuts,
  emitSettledCellEvents,
  emitStaticCellEvents,
  mergeAllCriteria,
} from "./pipeline-settle";
import { exportAndPublishRepo } from "./publish";
import {
  type AreaChunkTask,
  resolveEffectiveChunkBudget,
  runCrossCheckers,
  runDualScorers,
  type ScoredSlotData,
  validateChunkPreflight,
} from "./scoring";
import { evaluateMeasuredCriteria, evaluateStaticClauses, prepareDependencies } from "./static-clauses";
import {
  defaultRunsDir,
  estimateRunTimings,
  findCarriedBroadRead,
  loadLatestScoreboardEntry,
  loadPublishConfig,
  resolveRepoSlug,
} from "./store";
import { ensureWorkspaceArea } from "./workspace-area";

interface RunOptions {
  repo: string;
  ref?: string;
  runsDir?: string;
  runId?: string;
  staticOnly?: boolean;
  trustedProbes?: boolean;
  skepticOnly?: boolean;
  noPublish?: boolean;
  maxTokensPerChunk?: number;
  map?: HealthMap;
  areas?: string[];
  angles?: string[];
  scorerA?: SelectedModel;
  scorerB?: SelectedModel;
  broadModel?: SelectedModel | null;
}

interface RunOutcome {
  runId: string;
  repoSlug: string;
  runDir: string;
  sha: string;
  commitUrl: string | null;
  staticDossier: StaticDossier;
  chunksByArea: Record<string, { id: string; fileCount: number; tokens: number }[]>;
  passing: number;
  counted: number;
  coverage: Coverage;
  unruled: number;
  fixPacketCount: number;
}

function resolveSkepticSlot(runOpts: RunOptions, prevBoard: StoredScoreboard | null): "a" | "b" | undefined {
  if (!runOpts.skepticOnly || !runOpts.map || !prevBoard) return undefined;
  const targetIds = new Set(runOpts.map.criteria.map((c) => c.id));
  const relevant = prevBoard.criteria.filter((c) => targetIds.has(c.id));
  const aFails = relevant.filter((c) => c.a?.grade !== "A").length;
  const bFails = relevant.filter((c) => c.b?.grade !== "A").length;
  return aFails > 0 && bFails === 0 ? "a" : bFails > 0 && aFails === 0 ? "b" : undefined;
}

async function runLlmStages(opts: {
  runOpts: RunOptions;
  tasks: readonly AreaChunkTask[];
  staticByCriterion: Record<string, Record<string, boolean | null>>;
  measuredOutcomes: Record<string, MeasuredOutcome>;
  prevBoard: StoredScoreboard | null;
  reuseDir?: string;
  srcDir: string;
  runDir: string;
  events: EventLog;
  onUsage: (modelId: string, usage: TokenUsage) => void;
}): Promise<{ slotA: ScoredSlotData; slotB: ScoredSlotData; reused: number; rulings: Rulings }> {
  const empty: ScoredSlotData = { byCriterion: new Map(), defects: [], cuts: [] };
  const { scorerA, scorerB, staticOnly, map } = opts.runOpts;
  if (staticOnly || !scorerA || !scorerB || opts.tasks.length === 0) {
    return { slotA: empty, slotB: empty, reused: 0, rulings: {} };
  }

  const forceSlot = resolveSkepticSlot(opts.runOpts, opts.prevBoard);
  const preflightError = validateChunkPreflight(opts.tasks, [scorerA, scorerB]);
  if (preflightError) throw new Error(preflightError);
  if ([scorerA, scorerB].some((s) => s.model.cli === "agy")) await requireIsolatedLogin();
  const activeSlots: ("a" | "b")[] = ["a", "b"];
  opts.events.emit({
    type: "phase.changed",
    at: new Date().toISOString(),
    phase: "scoring",
    detail: `Scoring ${opts.tasks.length} chunks with ${scorerA.model.id} and ${scorerB.model.id}`,
    activeSlots,
    expectedScorerCalls: opts.tasks.length * activeSlots.length,
  });

  const { scheduler, slotA, slotB, reused } = await runDualScorers({
    tasks: opts.tasks,
    originals: new Map(map?.criteria.map((c) => [c.id, c])),
    scorerA,
    scorerB,
    forceSlot,
    reuseDir: opts.runOpts.skepticOnly && !forceSlot ? undefined : opts.reuseDir,
    staticByCriterion: opts.staticByCriterion,
    srcDir: opts.srcDir,
    runDir: opts.runDir,
    events: opts.events,
    onUsage: opts.onUsage,
  });

  const firstPass = mergeAllCriteria(map, opts.staticByCriterion, slotA, slotB, {}, opts.measuredOutcomes);
  let rulings: Rulings = {};
  const requests = [...firstPass.unruled, ...supportRequests(firstPass.merged)];
  if (requests.length > 0) {
    const claims = buildDisputedClaims(requests, firstPass.merged, map, [slotA, slotB]);
    opts.events.emit({
      type: "phase.changed",
      at: new Date().toISOString(),
      phase: "checking",
      detail: `Cross-checking ${claims.length} disputed clause(s)`,
    });
    rulings = await runCrossCheckers({
      scheduler,
      claims,
      tasks: opts.tasks,
      scorerA,
      scorerB,
      srcDir: opts.srcDir,
      events: opts.events,
      onUsage: opts.onUsage,
    });
  }
  return { slotA, slotB, rulings, reused };
}

async function finalizeScoreboard(opts: {
  excluded: Coverage["excluded"];
  reused: number;
  runId: string;
  runsDir: string;
  slug: string;
  sha: string;
  commitUrl: string | null;
  runDir: string;
  srcDir: string;
  runOpts: RunOptions;
  merged: readonly MergedCriterion[];
  unruled: readonly string[];
  cuts: readonly CutCandidate[];
  markers: readonly PonytailMarker[];
  callersByFile: Record<string, string[]>;
  events: EventLog;
  startedAt: number;
  usageEntries: Array<{ model: string; usage: TokenUsage }>;
}): Promise<{ passing: number; counted: number; fixPacketCount: number; coverage: Coverage }> {
  const { runOpts, unruled, events } = opts;
  const merged = explainGaps(opts.merged, await events.readAll(), !!runOpts.staticOnly);
  emitSettledCellEvents(merged, runOpts.map, events);
  const { passing, counted, fixPacketCount, scoreboard } = assembleScoreboard({
    runId: opts.runId,
    slug: opts.slug,
    sha: opts.sha,
    commitUrl: opts.commitUrl,
    map: runOpts.map,
    models: {
      scorerA: runOpts.scorerA?.model.id ?? null,
      scorerB: runOpts.scorerB?.model.id ?? null,
      broad: runOpts.broadModel?.model.id ?? null,
    },
    merged,
    callersByFile: opts.callersByFile,
  });
  scoreboard.reused = opts.reused;
  // Keep every criterion visible to Broad Read, even when full scorer transcripts exceed context.
  const dossierJson = JSON.stringify({
    areas: scoreboard.areas,
    criteria: merged.map(
      ({ id, question, threshold, grade, single, gaps, failingClauses, quotesByClause, a, b }) => ({
        id,
        question,
        threshold,
        grade,
        single,
        gaps,
        failingClauses: failingClauses.map((c) => ({
          ...c,
          files: [...new Set(quotesByClause[c.id]?.map((q) => q.file))].slice(0, 4),
        })),
        reasons: [a?.why.slice(0, 600), b?.why.slice(0, 600)],
      }),
    ),
  });

  if (!runOpts.staticOnly && runOpts.broadModel) {
    events.emit({
      type: "phase.changed",
      at: new Date().toISOString(),
      phase: "broad",
      detail: `Running executive Broad Read with ${runOpts.broadModel.model.id}`,
    });
    const previousBroad = await findCarriedBroadRead(opts.runsDir, opts.slug, opts.runId);
    const activeAreas = new Set(merged.map((c) => c.area));
    await runBroadRead({
      model: runOpts.broadModel,
      srcDir: opts.srcDir,
      runDir: opts.runDir,
      runId: opts.runId,
      dossierJson,
      cuts: opts.cuts,
      markers: opts.markers,
      previousBroad,
      activeAreas,
      events,
      onUsage: (model, usage) => opts.usageEntries.push({ model, usage }),
    });
  }

  const usage = summarizeRunUsage(opts.usageEntries);
  const coverage = auditCoverage(
    merged,
    await events.readAll(),
    unruled.length,
    opts.excluded,
    implicitModeCount(runOpts.map?.criteria.flatMap((c) => c.checks ?? [])),
    !!runOpts.broadModel && !runOpts.staticOnly,
  );
  const finalBoard: StoredScoreboard = { ...scoreboard, usage, coverage };
  await writeFile(join(opts.runDir, "scoreboard.json"), JSON.stringify(finalBoard, null, 2));

  const durationMs = Math.round(performance.now() - opts.startedAt);
  events.emit({
    type: "phase.changed",
    at: new Date().toISOString(),
    phase: "done",
    detail: `${formatCoverage(coverage)} in ${(durationMs / 1000).toFixed(1)}s`,
  });
  events.emit({
    type: "run.done",
    coverage,
    at: new Date().toISOString(),
    passing,
    counted,
    unruled: unruled.length,
    fixPacketCount,
    durationMs,
    ...(usage ? { usage } : {}),
  });
  return { passing, counted, fixPacketCount, coverage };
}

function emitRunStart(
  events: EventLog,
  opts: RunOptions,
  meta: {
    runId: string;
    slug: string;
    sha: string;
    commitUrl: string | null;
    estimates?: { scorerByKey: Record<string, number>; broadMs?: number; totalMs?: number };
  },
): void {
  events.emit({
    type: "run.started",
    at: new Date().toISOString(),
    runId: meta.runId,
    repo: meta.slug,
    sha: meta.sha,
    commitUrl: meta.commitUrl,
    areas: opts.map?.areas.map((a) => a.key) ?? ["repo"],
    models: {
      scorerA: opts.scorerA?.model.id ?? null,
      scorerB: opts.scorerB?.model.id ?? null,
      broad: opts.broadModel?.model.id ?? null,
    },
    ...(meta.estimates ? { estimates: meta.estimates } : {}),
  });
  events.emit({
    type: "phase.changed",
    at: new Date().toISOString(),
    phase: "snapshot",
    detail: `Creating clean worktree snapshot at ${meta.sha.slice(0, 9)}`,
  });
}
function emitQueued(events: EventLog, opts: RunOptions) {
  for (const c of opts.map?.criteria ?? []) {
    events.emit({
      type: "cell.state",
      at: new Date().toISOString(),
      area: c.area,
      angle: c.angle,
      criterionId: c.id,
      state: "queued",
    });
  }
}

async function resolveActiveMap(
  opts: RunOptions,
  filteredInitMap: HealthMap | undefined,
  slug: string,
  tracked: readonly string[],
  runDir: string,
  events: EventLog,
): Promise<HealthMap | undefined> {
  if (filteredInitMap || opts.staticOnly) return filteredInitMap;
  const mapperModel = opts.broadModel ?? opts.scorerA;
  if (!mapperModel) return undefined;
  const generated = await generateAutoMap({
    slug,
    trackedFiles: tracked,
    model: mapperModel,
    runDir,
    events,
  });
  return filterMapScope(generated ? ensureWorkspaceArea(generated) : undefined, opts.areas, opts.angles);
}

async function initRunContext(opts: RunOptions) {
  const fullMap = opts.map ? ensureWorkspaceArea(opts.map) : undefined;
  const filteredInitMap = filterMapScope(fullMap, opts.areas, opts.angles);
  const scopedOpts = filteredInitMap === opts.map ? opts : { ...opts, map: filteredInitMap };
  const slug = resolveRepoSlug(opts.repo, filteredInitMap);
  const runId = opts.runId ?? new Date().toISOString().replace(/[:.]/g, "-");
  const runDir = join(opts.runsDir ?? defaultRunsDir(), slug, runId);
  const srcDir = join(runDir, "src");
  await mkdir(runDir, { recursive: true });
  const events = new EventLog(join(runDir, "events.jsonl"));
  return { fullMap, filteredInitMap, scopedOpts, slug, runId, runDir, srcDir, events };
}

async function collectEvidence(
  ctx: Awaited<ReturnType<typeof initRunContext>>,
  activeMap: HealthMap | undefined,
  scopedTracked: string[],
  allTracked: string[],
  opts: RunOptions,
) {
  const ready = await prepareDependencies(ctx.fullMap ? activeMap : undefined, ctx.srcDir, ctx.events);

  const { staticDossier, edges, graphSummary } = await runStaticAndGraph(
    ctx.srcDir,
    ctx.runDir,
    scopedTracked,
    activeMap,
    ctx.events,
  );
  const staticByCriterion = activeMap
    ? evaluateStaticClauses(activeMap, ready ? staticDossier : { ...staticDossier, tools: [] }, allTracked)
    : {};
  const measured =
    activeMap && ctx.fullMap
      ? await evaluateMeasuredCriteria(activeMap, ctx.srcDir, ctx.events, ready, opts.trustedProbes)
      : undefined;
  const probes = measured?.probes ?? {};
  const measuredOutcomes = measured?.outcomes ?? {};
  for (const [id, row] of Object.entries(measured?.answers ?? {}))
    staticByCriterion[id] = { ...staticByCriterion[id], ...row };
  return { ready, probes, staticDossier, edges, graphSummary, staticByCriterion, measuredOutcomes };
}
async function prepareRunArtifacts(
  opts: RunOptions,
  ctx: Awaited<ReturnType<typeof initRunContext>>,
  runsDir: string,
  planOnly = false,
) {
  const sha = await resolveHeadSha(opts.repo, opts.ref ?? "HEAD");
  const commitUrl = await resolveCommitUrl(opts.repo, sha);
  const estimates = await estimateRunTimings(runsDir, ctx.slug, ctx.runId);
  emitRunStart(ctx.events, ctx.scopedOpts, { runId: ctx.runId, slug: ctx.slug, sha, commitUrl, estimates });
  await createWorktreeSnapshot(opts.repo, ctx.srcDir, sha);
  const allTracked = await listTrackedFiles(ctx.srcDir);
  const { files: tracked, omitted } = await snapshotSources(ctx.srcDir, allTracked);
  const requested = await resolveActiveMap(
    opts,
    ctx.filteredInitMap,
    ctx.slug,
    tracked,
    ctx.runDir,
    ctx.events,
  );
  const full = ctx.fullMap ?? requested;
  const selection = full ? selectScope(full, tracked) : undefined;
  const whole = selection?.map;
  const activeMap = filterMapScope(whole, opts.areas, opts.angles);
  const runOpts = { ...ctx.scopedOpts, map: activeMap };
  const scopedTracked = selection?.included ?? tracked;
  emitQueued(ctx.events, runOpts);
  const { ready, probes, staticDossier, edges, graphSummary, staticByCriterion, measuredOutcomes } =
    await collectEvidence(ctx, activeMap, scopedTracked, allTracked, opts);
  ctx.events.emit({
    type: "phase.changed",
    at: new Date().toISOString(),
    phase: "preparing",
    detail: "Indexing files and preparing evidence chunks",
  });
  emitStaticCellEvents(activeMap, staticByCriterion, ctx.events, measuredOutcomes);
  const effectiveMaxTokens = resolveEffectiveChunkBudget(
    [runOpts.scorerA, runOpts.scorerB],
    runOpts.maxTokensPerChunk,
  );
  const index = whole
    ? await indexInputs(
        ctx.srcDir,
        scopedTracked,
        edges,
        whole,
        staticDossier,
        sha,
        selection?.scopes,
        allTracked,
      )
    : undefined;
  const { chunksByArea, tasks, gaps } = await prepareAreaChunks(
    ctx.srcDir,
    ctx.runDir,
    scopedTracked,
    edges,
    activeMap,
    staticDossier,
    ctx.events,
    {
      staticOnly: runOpts.staticOnly && !planOnly,
      maxTokensPerChunk: effectiveMaxTokens,
      index,
      answers: staticByCriterion,
      probes,
    },
  );
  for (const [id, row] of Object.entries(gaps)) staticByCriterion[id] = { ...staticByCriterion[id], ...row };
  return {
    sha,
    commitUrl,
    whole,
    omitted,
    gaps,
    ready,
    probes,
    full,
    sourceIssues:
      index?.issues.filter((issue) => activeMap?.criteria.some((c) => c.id === issue.criterionId)) ?? [],
    excluded: selection?.excluded ?? [],
    activeMap,
    runOpts,
    staticDossier,
    graphSummary,
    staticByCriterion,
    measuredOutcomes,
    chunksByArea,
    index,
    tasks,
  };
}

function assignedChecks(criteria: HealthMap["criteria"]) {
  return criteria.flatMap((c) => c.checks?.map((ch) => `${c.id}|${ch.id}`) ?? []);
}

async function saveEvidence(
  runDir: string,
  opts: RunOptions,
  prepared: Awaited<ReturnType<typeof prepareRunArtifacts>>,
) {
  const { sha, full, activeMap, omitted, ready, probes, staticByCriterion, measuredOutcomes, index, tasks } =
    prepared;
  await writeFile(
    join(runDir, "evidence.json"),
    JSON.stringify({
      sha,
      engine: EVIDENCE_VERSION,
      sourceIssues: prepared.sourceIssues,
      runtime: Bun.version,
      map: full,
      selected: activeMap?.criteria.map((c) => c.id),
      omitted,
      ready,
      probes,
      staticByCriterion,
      measuredOutcomes,
      inputs: index?.inputs,
      models: [opts.scorerA, opts.scorerB, opts.broadModel].map(
        (m) => m && { id: m.model.id, provider: m.model.provider, effort: m.effort },
      ),
      gaps: prepared.gaps,
      assignments: tasks.map((t) => ({
        chunk: t.chunkId,
        tokens: t.tokens,
        files: t.files,
        criteria: t.criteria.map((c) => c.id),
        checks: assignedChecks(t.criteria),
        dependencyHash: t.dependencyHash,
      })),
    }),
  );
}
async function executePipelineBody(
  opts: RunOptions,
  ctx: Awaited<ReturnType<typeof initRunContext>>,
  runsDir: string,
  startedAt: number,
): Promise<RunOutcome> {
  const prepared = await prepareRunArtifacts(opts, ctx, runsDir);
  await saveEvidence(ctx.runDir, opts, prepared);
  const { sha, commitUrl, whole, excluded, activeMap, runOpts } = prepared;
  const { staticDossier, staticByCriterion, measuredOutcomes, chunksByArea } = prepared;
  const prevEntry = await loadLatestScoreboardEntry(runsDir, ctx.slug, ctx.runId);
  const prevBoard = prevEntry?.board ?? null;
  const usageEntries: Array<{ model: string; usage: TokenUsage }> = [];

  const isPartial = Boolean(opts.areas?.length || opts.angles?.length);
  const { slotA, slotB, rulings, reused } = await runLlmStages({
    reuseDir: isPartial && prevEntry ? join(runsDir, ctx.slug, prevEntry.runId) : undefined,
    runOpts,
    tasks: prepared.tasks,
    staticByCriterion,
    measuredOutcomes,
    prevBoard,
    srcDir: ctx.srcDir,
    runDir: ctx.runDir,
    events: ctx.events,
    onUsage: (model, usage) => usageEntries.push({ model, usage }),
  });
  await writeFile(
    join(ctx.runDir, "settlement.json"),
    JSON.stringify({ rulings, reused, slotA: [...slotA.byCriterion], slotB: [...slotB.byCriterion] }),
  );
  const { merged, unruled } = mergeAllCriteria(
    activeMap,
    staticByCriterion,
    slotA,
    slotB,
    rulings,
    measuredOutcomes,
    prevBoard,
  );
  const withLineage = applyCriterionLineage(
    merged,
    prevBoard,
    prevEntry?.runId ?? null,
    ctx.runId,
    activeMap,
  );
  const fullMerged = await carryForwardUntouched(
    withLineage.map((c) => ({ ...c, inputHash: prepared.index?.inputs[c.id] })),
    runsDir,
    ctx.slug,
    ctx.runId,
    isPartial,
    whole,
    prevBoard,
    prepared.index?.inputs,
  );
  const totals = await finalizeScoreboard({
    excluded,
    reused,
    runId: ctx.runId,
    runsDir,
    slug: ctx.slug,
    sha,
    commitUrl,
    runDir: ctx.runDir,
    srcDir: ctx.srcDir,
    runOpts,
    merged: fullMerged,
    unruled,
    cuts: dedupeCuts([...slotA.cuts, ...slotB.cuts]),
    markers: staticDossier.markers,
    callersByFile: prepared.graphSummary.callersByFile,
    events: ctx.events,
    startedAt,
    usageEntries,
  });
  await maybePublishRun(opts, runsDir, ctx.slug, ctx.runId);
  return {
    runId: ctx.runId,
    repoSlug: ctx.slug,
    runDir: ctx.runDir,
    sha,
    commitUrl,
    staticDossier,
    chunksByArea,
    ...totals,
    unruled: unruled.length,
  };
}

async function maybePublishRun(
  opts: RunOptions,
  runsDir: string,
  slug: string,
  runId: string,
): Promise<void> {
  if (opts.noPublish) return;
  try {
    const publishCfg = await loadPublishConfig(opts.repo);
    if (publishCfg?.mode === "branch") {
      await exportAndPublishRepo({ repo: opts.repo, runsDir, repoSlug: slug, config: publishCfg, runId });
    }
  } catch (err) {
    console.error(`[publish] non-fatal publish error:`, err instanceof Error ? err.message : String(err));
  }
}

/** Run an end-to-end codebase health audit inside an isolated git worktree with zero repo pollution. */
export async function runAuditPipeline(opts: RunOptions): Promise<RunOutcome> {
  const startedAt = performance.now();
  return withSnapshot(opts, async (ctx, runsDir) => {
    if (!opts.staticOnly && opts.broadModel) requireBroadSupport(opts.broadModel);
    return executePipelineBody(opts, ctx, runsDir, startedAt);
  });
}

// Uses the production planner but never enters scoring, settlement, history or publishing.
export async function planEvidence(input: {
  repo: string;
  map: HealthMap;
  runsDir: string;
  maxTokensPerChunk: number;
  trustedProbes?: boolean;
}) {
  if (!Number.isSafeInteger(input.maxTokensPerChunk) || input.maxTokensPerChunk < 20000)
    throw new Error("Expected a budget of at least 20000 tokens");
  const opts = { ...input, staticOnly: true, noPublish: true };
  return withSnapshot(opts, async (ctx, runsDir) => {
    const prepared = await prepareRunArtifacts(opts, ctx, runsDir, true);
    await saveEvidence(ctx.runDir, opts, prepared);
    const assignments = prepared.tasks.flatMap((t) => assignedChecks(t.criteria));
    return {
      ...planningCoverage(
        prepared.activeMap ?? input.map,
        prepared.staticByCriterion,
        prepared.measuredOutcomes,
        assignments,
      ),
      deferredCriteria:
        input.map.deferred?.filter((id) => !input.map.criteria.some((c) => c.id === id)).length ?? 0,
      runDir: ctx.runDir,
      sha: prepared.sha,
      packets: prepared.tasks.length,
      overBudgetPackets: prepared.tasks
        .filter((t) => t.tokens > input.maxTokensPerChunk)
        .map((t) => t.chunkId),
      estimatedInputPerScorer: prepared.tasks.reduce((n, t) => n + t.tokens, 0),
      blockedChecks: Object.values(prepared.gaps).reduce((n, row) => n + Object.keys(row).length, 0),
      sourceIssues: prepared.sourceIssues,
      excludedCriteria: prepared.excluded.length,
      setupReady: prepared.ready,
    };
  });
}

async function withSnapshot<T>(
  opts: RunOptions,
  run: (ctx: Awaited<ReturnType<typeof initRunContext>>, runsDir: string) => Promise<T>,
) {
  const ctx = await initRunContext(opts);
  const runsDir = opts.runsDir ?? defaultRunsDir();
  try {
    return await run(ctx, runsDir);
  } catch (err) {
    ctx.events.emit({
      type: "run.failed",
      at: new Date().toISOString(),
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  } finally {
    try {
      await removeWorktreeSnapshot(opts.repo, ctx.srcDir);
    } catch {
      // best-effort snapshot cleanup after run completes
    }
  }
}
