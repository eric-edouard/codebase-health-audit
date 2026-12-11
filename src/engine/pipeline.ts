import { mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildFixPackets, matchesAnyGlob } from "../core/batches";
import type { CutCandidate } from "../core/broad-schema";
import { areaPassRatio, criterionHash, isPassing, ladder } from "../core/ladder";
import { mergeCriterion } from "../core/merge";
import type { HealthMap, PonytailMarker, StaticDossier } from "../core/schemas";
import type { MergedCriterion, StoredScoreboard } from "../core/scoreboard-schema";
import { summarizeRunUsage, type TokenUsage } from "../core/usage";
import type { SelectedModel } from "../discovery/tiers";
import {
  createWorktreeSnapshot,
  filterSourceFiles,
  listTrackedFiles,
  removeWorktreeSnapshot,
  resolveCommitUrl,
  resolveHeadSha,
} from "../git/snapshot";
import { type GraphEdge, summarizeGraph } from "../graph/digest";
import { extractImportEdges } from "../graph/edges";
import { splitAreaIntoChunks } from "../graph/splitter";
import { packForceFedPrompt } from "../llm/prompt-packer";
import { clauseStateOf } from "../shared/policy";
import { runStaticEngine } from "../static/tools";
import { buildWorkspaceSummary } from "../static/workspace";
import { runBroadRead } from "./broad";
import { EventLog } from "./events";
import { generateAutoMap } from "./mapper";
import {
  type AreaChunkTask,
  type DisputedClaim,
  runCrossCheckers,
  runDualScorers,
  type ScoredSlotData,
} from "./scoring";
import { evaluateStaticClauses } from "./static-clauses";
import { defaultRunsDir, estimateRunTimings, loadLatestScoreboard, resolveRepoSlug } from "./store";
import { ensureWorkspaceArea, WORKSPACE_AREA } from "./workspace-area";

interface RunOptions {
  repo: string;
  ref?: string;
  runsDir?: string;
  runId?: string;
  staticOnly?: boolean;
  skepticOnly?: boolean;
  maxTokensPerChunk?: number;
  map?: HealthMap;
  areas?: string[];
  angles?: string[];
  scorerA?: SelectedModel;
  scorerB?: SelectedModel;
  broadModel?: SelectedModel | null;
}

function filterMapScope(
  map: HealthMap | undefined,
  areas?: readonly string[],
  angles?: readonly string[],
): HealthMap | undefined {
  if (!map) return undefined;
  const areaSet = areas && areas.length > 0 ? new Set(areas) : null;
  const angleSet = angles && angles.length > 0 ? new Set(angles) : null;
  if (!areaSet && !angleSet) return map;

  const criteria = map.criteria.filter(
    (c) => (!areaSet || areaSet.has(c.area)) && (!angleSet || angleSet.has(c.angle)),
  );
  const activeAreas = new Set(criteria.map((c) => c.area));
  const keptAreas = map.areas.filter((a) => activeAreas.has(a.key) || (areaSet?.has(a.key) ?? false));
  return { ...map, areas: keptAreas, criteria };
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
  unruled: number;
  fixPacketCount: number;
}

async function measureFiles(repoDir: string, files: readonly string[]) {
  const sized: { path: string; tokens: number }[] = [];
  for (const rel of files) {
    try {
      const st = await stat(join(repoDir, rel));
      if (st.isFile()) sized.push({ path: rel, tokens: Math.ceil(st.size / 4) });
    } catch {
      // skip missing
    }
  }
  return sized;
}

async function packAreaTasks(opts: {
  areaKey: string;
  srcDir: string;
  promptsDir: string;
  chunks: readonly { id: string; files: string[] }[];
  criteria: HealthMap["criteria"];
  tracked: readonly string[];
  staticFindings: StaticDossier["findings"];
  maxTokensPerChunk?: number;
}): Promise<AreaChunkTask[]> {
  const tasks: AreaChunkTask[] = [];
  const isWorkspace = opts.areaKey === WORKSPACE_AREA;
  const extraContext = isWorkspace ? buildWorkspaceSummary(opts.tracked) : undefined;
  for (const chunk of opts.chunks) {
    const packed = await packForceFedPrompt({
      repoDir: opts.srcDir,
      chunkId: chunk.id,
      files: chunk.files,
      criteria: opts.criteria,
      staticFindings: opts.staticFindings,
      extraContext,
      includeAllStaticFindings: isWorkspace,
      maxTokens: opts.maxTokensPerChunk,
    });
    await writeFile(join(opts.promptsDir, `${chunk.id}.md`), packed.prompt, "utf8");
    if (opts.criteria.length > 0) {
      tasks.push({
        area: opts.areaKey,
        chunkId: chunk.id,
        fileCount: packed.fileCount,
        tokens: packed.approxTokens,
        prompt: packed.prompt,
        criteria: opts.criteria,
      });
    }
  }
  return tasks;
}

async function prepareAreaChunks(
  srcDir: string,
  runDir: string,
  tracked: readonly string[],
  edges: readonly GraphEdge[],
  map: HealthMap | undefined,
  staticDossier: StaticDossier,
  events: EventLog,
  opts: RunOptions,
): Promise<{
  chunksByArea: Record<string, { id: string; fileCount: number; tokens: number }[]>;
  tasks: AreaChunkTask[];
}> {
  const chunksByArea: Record<string, { id: string; fileCount: number; tokens: number }[]> = {};
  const tasks: AreaChunkTask[] = [];
  if (!map) return { chunksByArea, tasks };

  const promptsDir = join(runDir, "prompts");
  if (!opts.staticOnly) await mkdir(promptsDir, { recursive: true });
  const testFileRe = /(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;

  for (const area of map.areas) {
    if (area.scope.length === 0) continue;
    const areaFiles = tracked.filter((f) => matchesAnyGlob(f, area.scope));
    const areaFileSet = new Set(areaFiles);
    const relatedTests = edges
      .filter((e) => areaFileSet.has(e.to) && testFileRe.test(e.from) && !areaFileSet.has(e.from))
      .map((e) => e.from);
    const sized = await measureFiles(srcDir, [...new Set([...areaFiles, ...relatedTests])]);
    const chunks = splitAreaIntoChunks(area.key, sized, edges, opts.maxTokensPerChunk ?? 350_000);
    chunksByArea[area.key] = chunks.map((c) => ({ id: c.id, fileCount: c.files.length, tokens: c.tokens }));

    if (chunks.length > 1) {
      events.emit({
        type: "area.split",
        at: new Date().toISOString(),
        area: area.key,
        totalTokens: sized.reduce((s, f) => s + f.tokens, 0),
        chunks: chunksByArea[area.key] ?? [],
      });
    }

    if (!opts.staticOnly) {
      const areaTasks = await packAreaTasks({
        areaKey: area.key,
        srcDir,
        promptsDir,
        chunks,
        criteria: map.criteria.filter((c) => c.area === area.key),
        tracked,
        staticFindings: staticDossier.findings,
        maxTokensPerChunk: opts.maxTokensPerChunk,
      });
      tasks.push(...areaTasks);
    }
  }
  return { chunksByArea, tasks };
}

function mergeAllCriteria(
  map: HealthMap | undefined,
  staticByCriterion: Record<string, Record<string, boolean>>,
  slotA: ScoredSlotData,
  slotB: ScoredSlotData,
  rulings: Record<string, boolean>,
): { merged: MergedCriterion[]; unruled: string[] } {
  const merged: MergedCriterion[] = [];
  const allUnruled: string[] = [];
  for (const criterion of map?.criteria ?? []) {
    const res = mergeCriterion({
      criterion,
      staticAnswers: staticByCriterion[criterion.id] ?? {},
      rawA: slotA.byCriterion.get(criterion.id) ?? null,
      rawB: slotB.byCriterion.get(criterion.id) ?? null,
      rulings,
      previousGrade: null,
    });
    merged.push(res.record);
    allUnruled.push(...res.unruled);
  }
  return { merged, unruled: allUnruled };
}

function emitStaticCellEvents(
  map: HealthMap | undefined,
  staticByCriterion: Record<string, Record<string, boolean>>,
  events: EventLog,
): void {
  for (const c of map?.criteria ?? []) {
    const checks = c.checks ?? [];
    const answers = staticByCriterion[c.id] ?? {};
    const clauses = checks.map((ch) => ({
      id: ch.id,
      tier: ch.grade,
      status: clauseStateOf(ch.id in answers ? answers[ch.id] : undefined),
    }));
    const anyFail = clauses.some((cl) => cl.status === "fail");
    const anyStatic = clauses.some((cl) => cl.status === "pass" || cl.status === "fail");
    const provisionalGrade = anyStatic ? ladder(checks, answers) : null;
    events.emit({
      type: "cell.state",
      at: new Date().toISOString(),
      area: c.area,
      angle: c.angle,
      criterionId: c.id,
      state: anyFail ? "static-fail" : anyStatic ? "static-pass" : "queued",
      provisionalGrade,
      clauses,
    });
  }
}

function emitSettledCellEvents(
  merged: readonly MergedCriterion[],
  map: HealthMap | undefined,
  events: EventLog,
): void {
  const byId = new Map((map?.criteria ?? []).map((c) => [c.id, c]));
  for (const c of merged) {
    const checks = byId.get(c.id)?.checks ?? [];
    const clauses = checks.map((ch) => ({
      id: ch.id,
      tier: ch.grade,
      status: clauseStateOf(c.checks[ch.id]),
    }));
    events.emit({
      type: "cell.state",
      at: new Date().toISOString(),
      area: c.area,
      angle: c.angle,
      criterionId: c.id,
      state: c.grade ? "settled" : "failed",
      grade: c.grade,
      clauses,
    });
  }
}

async function resolveSkepticPlan(runOpts: RunOptions): Promise<{
  onlySlot?: "a" | "b";
  prevBoard: StoredScoreboard | null;
}> {
  if (!runOpts.skepticOnly || !runOpts.map) return { prevBoard: null };
  const prevBoard = await loadLatestScoreboard(
    runOpts.runsDir ?? defaultRunsDir(),
    runOpts.map.repo,
    runOpts.runId,
  );
  if (!prevBoard) return { prevBoard: null };
  const targetIds = new Set(runOpts.map.criteria.map((c) => c.id));
  const relevant = prevBoard.criteria.filter((c) => targetIds.has(c.id));
  const aFails = relevant.filter((c) => c.a?.grade !== "A").length;
  const bFails = relevant.filter((c) => c.b?.grade !== "A").length;
  const onlySlot = aFails > 0 && bFails === 0 ? "a" : bFails > 0 && aFails === 0 ? "b" : undefined;
  return { onlySlot, prevBoard };
}

function hydrateCarriedSlot(
  onlySlot: "a" | "b",
  prevBoard: StoredScoreboard,
  slotA: ScoredSlotData,
  slotB: ScoredSlotData,
): void {
  const carriedTarget = onlySlot === "a" ? slotB : slotA;
  const carriedKey = onlySlot === "a" ? "b" : "a";
  for (const c of prevBoard.criteria) {
    const prevSlot = c[carriedKey];
    if (prevSlot && !carriedTarget.byCriterion.has(c.id)) {
      carriedTarget.byCriterion.set(c.id, {
        id: c.id,
        checks: prevSlot.answers,
        rows: [],
        why: prevSlot.why,
        fix: prevSlot.fix,
      });
    }
  }
}

async function runLlmStages(opts: {
  runOpts: RunOptions;
  tasks: readonly AreaChunkTask[];
  staticByCriterion: Record<string, Record<string, boolean>>;
  srcDir: string;
  runDir: string;
  events: EventLog;
  onUsage: (modelId: string, usage: TokenUsage) => void;
}): Promise<{ slotA: ScoredSlotData; slotB: ScoredSlotData; rulings: Record<string, boolean> }> {
  const empty: ScoredSlotData = { byCriterion: new Map(), defects: [], cuts: [] };
  const { scorerA, scorerB, staticOnly, map } = opts.runOpts;
  if (staticOnly || !scorerA || !scorerB || opts.tasks.length === 0) {
    return { slotA: empty, slotB: empty, rulings: {} };
  }

  const { onlySlot, prevBoard } = await resolveSkepticPlan(opts.runOpts);
  opts.events.emit({
    type: "phase.changed",
    at: new Date().toISOString(),
    phase: "scoring",
    detail: onlySlot
      ? `Skeptic-only re-check (${opts.tasks.length} chunk(s)) with ${onlySlot === "a" ? scorerA.model.id : scorerB.model.id}`
      : `Scoring ${opts.tasks.length} area chunk(s) with ${scorerA.model.id} & ${scorerB.model.id}`,
  });

  const { slotA, slotB } = await runDualScorers({
    tasks: opts.tasks,
    scorerA,
    scorerB,
    onlySlot,
    srcDir: opts.srcDir,
    runDir: opts.runDir,
    events: opts.events,
    onUsage: opts.onUsage,
  });
  if (onlySlot && prevBoard) hydrateCarriedSlot(onlySlot, prevBoard, slotA, slotB);

  const firstPass = mergeAllCriteria(map, opts.staticByCriterion, slotA, slotB, {});
  let rulings: Record<string, boolean> = {};
  if (firstPass.unruled.length > 0) {
    const claims = buildDisputedClaims(firstPass.unruled, firstPass.merged, map);
    opts.events.emit({
      type: "phase.changed",
      at: new Date().toISOString(),
      phase: "checking",
      detail: `Cross-checking ${claims.length} disputed clause(s)`,
    });
    rulings = await runCrossCheckers({
      claims,
      scorerA,
      scorerB,
      srcDir: opts.srcDir,
      events: opts.events,
      onUsage: opts.onUsage,
    });
  }
  return { slotA, slotB, rulings };
}

function buildDisputedClaims(
  unruledKeys: readonly string[],
  merged: readonly MergedCriterion[],
  map: HealthMap | undefined,
): DisputedClaim[] {
  const byId = new Map(merged.map((m) => [m.id, m]));
  const mapById = new Map((map?.criteria ?? []).map((c) => [c.id, c]));
  const claims: DisputedClaim[] = [];
  for (const key of unruledKeys) {
    const [criterionId, clauseId, slot] = key.split("|");
    if (!criterionId || !clauseId || (slot !== "a" && slot !== "b")) continue;
    const record = byId.get(criterionId);
    const crit = mapById.get(criterionId);
    const slotData = slot === "a" ? record?.a : record?.b;
    const ask = crit?.checks?.find((c) => c.id === clauseId)?.ask ?? clauseId;
    claims.push({
      key,
      criterionId,
      clauseId,
      ask,
      slot,
      why: slotData?.why ?? "",
      quotes: slotData?.quotesByClause[clauseId] ?? [],
    });
  }
  return claims;
}

function dedupeCuts(cuts: readonly CutCandidate[]): CutCandidate[] {
  const seen = new Map<string, CutCandidate>();
  for (const c of cuts) {
    const key = `${c.tag}\0${c.paths.join(",")}\0${c.what.toLowerCase().trim()}`;
    const prev = seen.get(key);
    if (!prev || c.estimatedLines > prev.estimatedLines) seen.set(key, c);
  }
  return [...seen.values()].sort((a, b) => b.estimatedLines - a.estimatedLines);
}

async function carryForwardUntouched(
  merged: readonly MergedCriterion[],
  runsDir: string,
  slug: string,
  runId: string,
  isPartial: boolean,
  fullMap?: HealthMap,
): Promise<MergedCriterion[]> {
  if (!isPartial) return [...merged];
  const prev = await loadLatestScoreboard(runsDir, slug, runId);
  if (!prev) return [...merged];
  const freshIds = new Set(merged.map((c) => c.id));
  const validHashes = fullMap ? new Map(fullMap.criteria.map((c) => [c.id, criterionHash(c)])) : null;
  const carried = prev.criteria
    .filter((c) => {
      if (freshIds.has(c.id)) return false;
      if (!validHashes) return true;
      const expected = validHashes.get(c.id);
      return expected !== undefined && expected === c.hash;
    })
    .map((c) => ({ ...c, trend: "carried" as const }));
  return [...merged, ...carried];
}

async function writeScoreboardArtifacts(opts: {
  runId: string;
  slug: string;
  sha: string;
  commitUrl: string | null;
  runDir: string;
  runOpts: RunOptions;
  merged: readonly MergedCriterion[];
  callersByFile: Record<string, string[]>;
}): Promise<{ passing: number; counted: number; fixPacketCount: number; scoreboard: StoredScoreboard }> {
  const { runOpts, merged } = opts;
  const areaKeys = [
    ...new Set([...(runOpts.map?.areas.map((a) => a.key) ?? []), ...merged.map((c) => c.area)]),
  ];
  const areaStats = Object.fromEntries(
    areaKeys.map((key) => [key, areaPassRatio(merged.filter((c) => c.area === key))]),
  );
  const counted = merged.filter((c) => c.counted);
  const passing = counted.filter((c) => isPassing(c.grade)).length;
  const packets = buildFixPackets(merged, runOpts.map?.hubs ?? [], opts.callersByFile);

  const scoreboard: StoredScoreboard = {
    runId: opts.runId,
    repo: opts.slug,
    at: new Date().toISOString(),
    sha: opts.sha,
    commitUrl: opts.commitUrl,
    models: {
      scorerA: runOpts.scorerA?.model.id ?? null,
      scorerB: runOpts.scorerB?.model.id ?? null,
      broad: runOpts.broadModel?.model.id ?? null,
    },
    areas: areaStats,
    criteria: [...merged],
    fixPackets: packets,
  };
  return { passing, counted: counted.length, fixPacketCount: packets.length, scoreboard };
}

async function finalizeScoreboard(opts: {
  runId: string;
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
}): Promise<{ passing: number; counted: number; fixPacketCount: number }> {
  const { runOpts, merged, unruled, events } = opts;
  emitSettledCellEvents(merged, runOpts.map, events);
  const { passing, counted, fixPacketCount, scoreboard } = await writeScoreboardArtifacts(opts);
  const dossierJson = JSON.stringify(scoreboard, null, 2);

  if (!runOpts.staticOnly && runOpts.broadModel) {
    events.emit({
      type: "phase.changed",
      at: new Date().toISOString(),
      phase: "broad",
      detail: `Running executive Broad Read with ${runOpts.broadModel.model.id}`,
    });
    await runBroadRead({
      model: runOpts.broadModel,
      srcDir: opts.srcDir,
      runDir: opts.runDir,
      dossierJson,
      cuts: opts.cuts,
      markers: opts.markers,
      events,
      onUsage: (model, usage) => opts.usageEntries.push({ model, usage }),
    });
  }

  const usage = summarizeRunUsage(opts.usageEntries);
  const finalBoard: StoredScoreboard = usage ? { ...scoreboard, usage } : scoreboard;
  await writeFile(join(opts.runDir, "scoreboard.json"), JSON.stringify(finalBoard, null, 2));

  const durationMs = Math.round(performance.now() - opts.startedAt);
  events.emit({
    type: "phase.changed",
    at: new Date().toISOString(),
    phase: "done",
    detail: `Audit complete in ${(durationMs / 1000).toFixed(1)}s`,
  });
  events.emit({
    type: "run.done",
    at: new Date().toISOString(),
    passing,
    counted,
    unruled: unruled.length,
    fixPacketCount,
    durationMs,
    ...(usage ? { usage } : {}),
  });

  return { passing, counted, fixPacketCount };
}

async function runStaticAndGraph(
  srcDir: string,
  runDir: string,
  tracked: readonly string[],
  map: HealthMap | undefined,
  events: EventLog,
) {
  events.emit({
    type: "phase.changed",
    at: new Date().toISOString(),
    phase: "static",
    detail: `Running zero-pollution static checks on ${tracked.length} source files`,
  });
  const staticDossier = await runStaticEngine(srcDir, tracked, {
    onToolStart: (tool, command) =>
      events.emit({ type: "static.tool.started", at: new Date().toISOString(), tool, command }),
    onToolDone: (toolRun, sampleFindings) =>
      events.emit({
        type: "static.tool.done",
        at: new Date().toISOString(),
        tool: toolRun.tool,
        status: toolRun.status,
        durationMs: toolRun.durationMs,
        findingCount: toolRun.findingCount,
        sampleFindings,
        reason: toolRun.reason,
      }),
  });
  await writeFile(join(runDir, "static-dossier.json"), JSON.stringify(staticDossier, null, 2));

  events.emit({
    type: "phase.changed",
    at: new Date().toISOString(),
    phase: "graph",
    detail: "Extracting import graph, cycles, and caller blast radius",
  });
  const edges = await extractImportEdges(srcDir, tracked);
  const areaOf = (file: string): string | null =>
    map?.areas.find((a) => a.scope.length > 0 && matchesAnyGlob(file, a.scope))?.key ?? null;
  const graphSummary = summarizeGraph(edges, areaOf);
  await writeFile(join(runDir, "graph-summary.json"), JSON.stringify(graphSummary, null, 2));
  events.emit({
    type: "graph.done",
    at: new Date().toISOString(),
    fileCount: tracked.length,
    edgeCount: edges.length,
    cycleCount: graphSummary.cycles.length,
    twoWayPairCount: graphSummary.twoWayAreaPairs.length,
  });
  return { staticDossier, edges, graphSummary };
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
  srcDir: string,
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
    srcDir,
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

/**
 * Full code-driven v2 audit pipeline:
 * 1. Isolated git worktree snapshot (zero mutation of target working tree)
 * 2. Parallel zero-pollution ephemeral static engine
 * 3. Import graph extraction (cycles, two-way area pairs, caller blast radius) + <=350k area splitting
 * 4. Dual-provider force-fed LLM scoring + sharded cross-checker + Broad Read (when models provided)
 * 5. Scoreboard + 1-PR Agent Fix Packets + append-only events.jsonl stream
 */
export async function runAuditPipeline(opts: RunOptions): Promise<RunOutcome> {
  const startedAt = performance.now();
  const { fullMap, filteredInitMap, scopedOpts, slug, runId, runDir, srcDir, events } =
    await initRunContext(opts);

  try {
    const sha = await resolveHeadSha(opts.repo, opts.ref ?? "HEAD");
    const commitUrl = await resolveCommitUrl(opts.repo, sha);
    const estimates = await estimateRunTimings(opts.runsDir ?? defaultRunsDir(), slug, runId);
    emitRunStart(events, scopedOpts, { runId, slug, sha, commitUrl, estimates });
    await createWorktreeSnapshot(opts.repo, srcDir, sha);
    const tracked = filterSourceFiles(await listTrackedFiles(srcDir));
    const activeMap = await resolveActiveMap(opts, filteredInitMap, slug, tracked, srcDir, runDir, events);
    const effectiveOpts = activeMap === scopedOpts.map ? scopedOpts : { ...scopedOpts, map: activeMap };
    const { staticDossier, edges, graphSummary } = await runStaticAndGraph(
      srcDir,
      runDir,
      tracked,
      activeMap,
      events,
    );
    const staticByCriterion = activeMap ? evaluateStaticClauses(activeMap, staticDossier) : {};
    emitStaticCellEvents(activeMap, staticByCriterion, events);
    const { chunksByArea, tasks } = await prepareAreaChunks(
      srcDir,
      runDir,
      tracked,
      edges,
      activeMap,
      staticDossier,
      events,
      effectiveOpts,
    );
    const usageEntries: Array<{ model: string; usage: TokenUsage }> = [];
    const { slotA, slotB, rulings } = await runLlmStages({
      runOpts: effectiveOpts,
      tasks,
      staticByCriterion,
      srcDir,
      runDir,
      events,
      onUsage: (model, usage) => usageEntries.push({ model, usage }),
    });
    const { merged, unruled } = mergeAllCriteria(activeMap, staticByCriterion, slotA, slotB, rulings);
    const fullMerged = await carryForwardUntouched(
      merged,
      opts.runsDir ?? defaultRunsDir(),
      slug,
      runId,
      Boolean(opts.areas?.length || opts.angles?.length),
      fullMap,
    );
    const totals = await finalizeScoreboard({
      runId,
      slug,
      sha,
      commitUrl,
      runDir,
      srcDir,
      runOpts: effectiveOpts,
      merged: fullMerged,
      unruled,
      cuts: dedupeCuts([...slotA.cuts, ...slotB.cuts]),
      markers: staticDossier.markers,
      callersByFile: graphSummary.callersByFile,
      events,
      startedAt,
      usageEntries,
    });
    return {
      runId,
      repoSlug: slug,
      runDir,
      sha,
      commitUrl,
      staticDossier,
      chunksByArea,
      ...totals,
      unruled: unruled.length,
    };
  } catch (err) {
    events.emit({
      type: "run.failed",
      at: new Date().toISOString(),
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  } finally {
    await removeWorktreeSnapshot(opts.repo, srcDir);
  }
}
