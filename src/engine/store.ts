import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { z } from "zod";
import { type BroadRead, BroadReadSchema } from "../core/broad-schema";
import { certified, needsRecheck } from "../core/grades";
import { gradeIndex } from "../core/ladder";
import { type PublishConfig, PublishConfigSchema } from "../core/publish-schema";
import { type HealthMap, MapSchema, StaticDossierSchema } from "../core/schemas";
import { GraphSummarySchema, type StoredScoreboard, StoredScoreboardSchema } from "../core/scoreboard-schema";
import type { BroadMeta, RunComparison, RunDetail, RunListEntry } from "../shared/types";
import { runPool } from "../static/exec";
import { EventLog } from "./events";

export function defaultRunsDir(): string {
  return process.env.HEALTH_RUNS_DIR ?? join(homedir(), ".local/share/codebase-health-audit");
}

export function resolveRepoSlug(repoPath: string, map?: { repo?: string }): string {
  return map?.repo ?? repoPath.split("/").filter(Boolean).pop() ?? "repo";
}

export async function loadRepoMap(repoDir: string, includeDeferred = false): Promise<HealthMap | undefined> {
  const mapFile = Bun.file(join(repoDir, "docs/health/map.json"));
  if (!(await mapFile.exists())) return;
  const map = MapSchema.parse(await mapFile.json());
  if (!map.deferred?.length) return map;
  const parked = new Set(map.deferred);
  const active = map.criteria.filter((c) => !parked.has(c.id));
  if (
    !active.length ||
    parked.size !== map.deferred.length ||
    active.length + parked.size !== map.criteria.length
  )
    throw new Error("Deferred criteria must be distinct, known IDs and leave at least one active criterion");
  return includeDeferred ? map : { ...map, criteria: active };
}

export async function loadPublishConfig(repoDir: string): Promise<PublishConfig | null> {
  const cfgFile = Bun.file(join(repoDir, "docs/health/publish.json"));
  return (await cfgFile.exists()) ? PublishConfigSchema.parse(await cfgFile.json()) : null;
}

async function readValidatedJson<T>(
  path: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
): Promise<T | null> {
  try {
    const parsed = schema.safeParse(JSON.parse(await readFile(path, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function directories(path: string) {
  return (await readdir(path, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && !d.name.startsWith("."))
    .map((d) => d.name);
}
export async function listRuns(
  runsDir: string,
  repoSlug?: string,
  onIncomplete?: (repo: string, id: string) => Promise<void>,
): Promise<RunListEntry[]> {
  const entries: RunListEntry[] = [];
  let repos: string[];
  try {
    repos = (await directories(runsDir)).filter((name) => !repoSlug || repoSlug === name);
  } catch {
    return [];
  }

  for (const repo of repos) {
    let runIds: string[];
    try {
      runIds = (await directories(join(runsDir, repo))).sort().reverse();
      if (!onIncomplete) runIds = runIds.slice(0, 50);
    } catch {
      continue;
    }
    const loaded = await runPool(runIds, 6, async (runId, index) => {
      if (index >= 50 && existsSync(join(runsDir, repo, runId, "scoreboard.json"))) return null;
      const board = await readValidatedJson(
        join(runsDir, repo, runId, "scoreboard.json"),
        StoredScoreboardSchema,
      );
      if (!board) {
        await onIncomplete?.(repo, runId);
        return null;
      }
      const counted = board.criteria.filter((c) => c.counted);
      const passing = counted.filter((c) => certified(c)).length;
      const fresh = board.criteria.filter((c) => c.trend !== "carried");
      const nonA = board.criteria.filter(needsRecheck);
      return {
        runId,
        repo,
        at: board.at ?? runId,
        sha: board.sha,
        commitUrl: board.commitUrl,
        models: board.models,
        coverage: board.coverage,
        usage: board.usage,
        passing,
        counted: counted.length,
        fixPacketCount: board.fixPackets.length,
        areas: board.areas,
        scoredScope: {
          areas: [...new Set(fresh.map((c) => c.area))],
          angles: [...new Set(fresh.map((c) => c.angle))],
        },
        nonAScope: {
          areas: [...new Set(nonA.map((c) => c.area))],
          angles: [...new Set(nonA.map((c) => c.angle))],
        },
      } satisfies RunListEntry;
    });
    for (const item of loaded) {
      if (item) entries.push(item);
    }
  }
  return entries.sort((a, b) => b.runId.localeCompare(a.runId));
}

async function olderRunIds(runsDir: string, repoSlug: string, beforeRunId?: string): Promise<string[]> {
  try {
    const all = (await readdir(join(runsDir, repoSlug))).sort().reverse();
    return beforeRunId ? all.filter((id) => id < beforeRunId) : all;
  } catch {
    return [];
  }
}

/** Resolve the `"latest"` stream alias to the newest run folder on disk with an `events.jsonl`. */
export async function resolveLatestRunId(runsDir: string, repoSlug: string): Promise<string | null> {
  const slugDir = join(runsDir, repoSlug);
  for (const runId of (await olderRunIds(runsDir, repoSlug)).slice(0, 20)) {
    if (existsSync(join(slugDir, runId, "events.jsonl"))) return runId;
  }
  return null;
}

export async function loadLatestScoreboardEntry(
  runsDir: string,
  repoSlug: string,
  excludeRunId?: string,
): Promise<{ runId: string; board: StoredScoreboard } | null> {
  const slugDir = join(runsDir, repoSlug);
  for (const runId of (await olderRunIds(runsDir, repoSlug)).slice(0, 20)) {
    if (runId === excludeRunId) continue;
    const board = await readValidatedJson(join(slugDir, runId, "scoreboard.json"), StoredScoreboardSchema);
    if (board && board.criteria.length > 0) return { runId, board };
  }
  return null;
}

export async function findCarriedBroadRead(
  runsDir: string,
  repoSlug: string,
  runId: string,
): Promise<{ broadRead: BroadRead; fromRunId: string; fromSha: string } | null> {
  const slugDir = join(runsDir, repoSlug);
  for (const prevId of (await olderRunIds(runsDir, repoSlug, runId)).slice(0, 10)) {
    const broadRead = await readValidatedJson(join(slugDir, prevId, "broad.json"), BroadReadSchema);
    if (!broadRead) continue;
    const prevBoard = await readValidatedJson(
      join(slugDir, prevId, "scoreboard.json"),
      StoredScoreboardSchema,
    );
    return {
      broadRead,
      fromRunId: prevId,
      fromSha: prevBoard?.sha ?? prevId,
    };
  }
  return null;
}

function medianMs(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function recordTimingEvent(
  ev: Awaited<ReturnType<EventLog["readAll"]>>[number],
  byKey: Map<string, number[]>,
  broadTimes: number[],
  totalTimes: number[],
): void {
  if (ev.type === "scorer.done" && ev.ok && ev.durationMs > 0) {
    const list = byKey.get(ev.key) ?? [];
    list.push(ev.durationMs);
    byKey.set(ev.key, list);
  } else if (ev.type === "broad.done" && ev.ok && ev.durationMs > 0) {
    broadTimes.push(ev.durationMs);
  } else if (ev.type === "run.done" && typeof ev.durationMs === "number" && ev.durationMs > 0) {
    totalTimes.push(ev.durationMs);
  }
}

/** Estimate per-job and broad durations from the last 5 runs' events.jsonl for live progress bars. */
export async function estimateRunTimings(
  runsDir: string,
  repoSlug: string,
  excludeRunId?: string,
): Promise<{ scorerByKey: Record<string, number>; broadMs?: number; totalMs?: number } | undefined> {
  const ids = (await olderRunIds(runsDir, repoSlug)).filter((id) => id !== excludeRunId).slice(0, 5);
  const byKey = new Map<string, number[]>();
  const broadTimes: number[] = [];
  const totalTimes: number[] = [];

  for (const id of ids) {
    const events = await new EventLog(join(runsDir, repoSlug, id, "events.jsonl")).readAll();
    for (const ev of events) recordTimingEvent(ev, byKey, broadTimes, totalTimes);
  }

  if (byKey.size === 0 && broadTimes.length === 0) return undefined;
  const scorerByKey: Record<string, number> = {};
  for (const [k, vals] of byKey) scorerByKey[k] = medianMs(vals);
  return {
    scorerByKey,
    ...(broadTimes.length > 0 ? { broadMs: medianMs(broadTimes) } : {}),
    ...(totalTimes.length > 0 ? { totalMs: medianMs(totalTimes) } : {}),
  };
}

export async function loadRunDetail(
  runsDir: string,
  repoSlug: string,
  runId: string,
): Promise<RunDetail | null> {
  const dir = join(runsDir, repoSlug, runId);
  const scoreboard = await readValidatedJson(join(dir, "scoreboard.json"), StoredScoreboardSchema);
  const staticDossier = await readValidatedJson(join(dir, "static-dossier.json"), StaticDossierSchema);
  const graphSummary = await readValidatedJson(join(dir, "graph-summary.json"), GraphSummarySchema);
  let broadRead = await readValidatedJson(join(dir, "broad.json"), BroadReadSchema);
  let broadMeta: BroadMeta | null = null;

  const totalCount = scoreboard?.criteria.length ?? 0;
  const freshCount = scoreboard ? scoreboard.criteria.filter((c) => c.trend !== "carried").length : 0;

  if (broadRead && freshCount > 0 && freshCount < totalCount) {
    broadMeta = { freshCount, totalCount };
  } else if (!broadRead && scoreboard) {
    const carried = await findCarriedBroadRead(runsDir, repoSlug, runId);
    if (carried) {
      broadRead = carried.broadRead;
      broadMeta = {
        carriedFromRunId: carried.fromRunId,
        carriedFromSha: carried.fromSha,
        freshCount,
        totalCount,
      };
    }
  }

  const events = await new EventLog(join(dir, "events.jsonl")).readAll();
  if (!scoreboard && events.length === 0) return null;
  return {
    runId,
    repo: repoSlug,
    scoreboard,
    staticDossier,
    graphSummary,
    broadRead,
    broadMeta,
    events,
  };
}

export function compareScoreboards(
  baseId: string,
  base: StoredScoreboard,
  headId: string,
  head: StoredScoreboard,
): RunComparison {
  const baseById = new Map(base.criteria.map((c) => [c.id, c]));
  const improved: RunComparison["improved"] = [];
  const regressed: RunComparison["regressed"] = [];
  let passingDelta = 0,
    comparable = 0;
  let unchanged = 0;

  for (const c of head.criteria) {
    if (!c.counted) continue;
    const prev = baseById.get(c.id);
    if (
      !prev?.counted ||
      prev.hash !== c.hash ||
      prev.stale ||
      c.stale ||
      !prev.grade ||
      !c.grade ||
      prev.single ||
      c.single ||
      prev.trend === "carried" ||
      c.trend === "carried"
    )
      continue;
    comparable++;
    passingDelta += Number(certified(c)) - Number(certified(prev));
    if (prev.grade === c.grade) {
      unchanged++;
      continue;
    }
    if (prev.grade && c.grade) {
      if (gradeIndex(c.grade) < gradeIndex(prev.grade)) {
        improved.push({ id: c.id, area: c.area, angle: c.angle, from: prev.grade, to: c.grade });
      } else {
        regressed.push({ id: c.id, area: c.area, angle: c.angle, from: prev.grade, to: c.grade });
      }
    }
  }

  return {
    baseRunId: baseId,
    headRunId: headId,
    baseSha: base.sha,
    headSha: head.sha,
    baseCommitUrl: base.commitUrl,
    headCommitUrl: head.commitUrl,
    comparable,
    passingDelta,
    improved,
    regressed,
    unchanged,
  };
}
