import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { type BroadRead, BroadReadSchema } from "../core/broad-schema";
import { gradeIndex, isPassing } from "../core/ladder";
import { FixPacketSchema, GradeSchema, MergedCriterionSchema, StaticDossierSchema } from "../core/schemas";
import type { BroadMeta, RunComparison, RunDetail, RunListEntry, StoredScoreboard } from "../shared/types";
import { runPool } from "../static/exec";
import { EventLog } from "./events";

const StoredScoreboardSchema = z.object({
  runId: z.string().optional(),
  repo: z.string().optional(),
  sha: z.string(),
  commitUrl: z.string().nullable(),
  at: z.string().optional(),
  models: z
    .object({
      scorerA: z.string().nullable(),
      scorerB: z.string().nullable(),
      broad: z.string().nullable(),
    })
    .optional(),
  areas: z.record(
    z.string(),
    z.object({ passing: z.number(), counted: z.number(), worst: GradeSchema.nullable() }),
  ),
  criteria: z.array(MergedCriterionSchema),
  fixPackets: z.array(FixPacketSchema),
});

const GraphSummarySchema = z.object({
  cycles: z.array(z.array(z.string())),
  twoWayAreaPairs: z.array(z.object({ a: z.string(), b: z.string(), aToB: z.number(), bToA: z.number() })),
  callersByFile: z.record(z.string(), z.array(z.string())).optional(),
});

export function defaultRunsDir(): string {
  return process.env.HEALTH_RUNS_DIR ?? join(homedir(), ".local/share/codebase-health-audit");
}

export function resolveRepoSlug(repoPath: string, map?: { repo?: string }): string {
  return map?.repo ?? repoPath.split("/").filter(Boolean).pop() ?? "repo";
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

export async function listRuns(runsDir: string, repoSlug?: string): Promise<RunListEntry[]> {
  const entries: RunListEntry[] = [];
  let repos: string[];
  try {
    repos = repoSlug ? [repoSlug] : await readdir(runsDir);
  } catch {
    return [];
  }

  for (const repo of repos) {
    if (repo.startsWith(".")) continue;
    let runIds: string[];
    try {
      runIds = (await readdir(join(runsDir, repo))).sort().reverse().slice(0, 50);
    } catch {
      continue;
    }
    const loaded = await runPool(runIds, 6, async (runId) => {
      const board = await readValidatedJson(
        join(runsDir, repo, runId, "scoreboard.json"),
        StoredScoreboardSchema,
      );
      if (!board) return null;
      const counted = board.criteria.filter((c) => c.counted);
      const passing = counted.filter((c) => isPassing(c.grade)).length;
      const fresh = board.criteria.filter((c) => c.trend !== "carried");
      const nonA = board.criteria.filter((c) => c.grade !== "A");
      return {
        runId,
        repo,
        at: board.at ?? runId,
        sha: board.sha,
        commitUrl: board.commitUrl,
        models: board.models,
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

export async function loadLatestScoreboard(
  runsDir: string,
  repoSlug: string,
  excludeRunId?: string,
): Promise<StoredScoreboard | null> {
  const slugDir = join(runsDir, repoSlug);
  for (const runId of (await olderRunIds(runsDir, repoSlug)).slice(0, 20)) {
    if (runId === excludeRunId) continue;
    const board = await readValidatedJson(join(slugDir, runId, "scoreboard.json"), StoredScoreboardSchema);
    if (board && board.criteria.length > 0) return board;
  }
  return null;
}

async function findCarriedBroadRead(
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
  let unchanged = 0;

  for (const c of head.criteria) {
    if (!c.counted) continue;
    const prev = baseById.get(c.id);
    if (!prev || prev.grade === c.grade) {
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

  const basePassing = base.criteria.filter((c) => c.counted && (c.grade === "A" || c.grade === "B")).length;
  const headPassing = head.criteria.filter((c) => c.counted && (c.grade === "A" || c.grade === "B")).length;

  return {
    baseRunId: baseId,
    headRunId: headId,
    baseSha: base.sha,
    headSha: head.sha,
    baseCommitUrl: base.commitUrl,
    headCommitUrl: head.commitUrl,
    passingDelta: headPassing - basePassing,
    improved,
    regressed,
    unchanged,
  };
}
