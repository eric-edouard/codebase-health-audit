import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { gradeIndex, isPassing } from "../core/ladder";
import { BroadReadSchema, type StaticDossier } from "../core/schemas";
import type {
  BroadMeta,
  BroadRead,
  RunComparison,
  RunDetail,
  RunListEntry,
  StoredScoreboard,
} from "../shared/types";
import { runPool } from "../static/exec";
import { EventLog } from "./events";

export type { StoredScoreboard };

export function defaultRunsDir(): string {
  return process.env.HEALTH_RUNS_DIR ?? join(homedir(), ".local/share/codebase-health-audit");
}

export function resolveRepoSlug(repoPath: string, map?: { repo?: string }): string {
  return map?.repo ?? repoPath.split("/").filter(Boolean).pop() ?? "repo";
}

async function readJsonSafe<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

async function readBroadJson(path: string): Promise<BroadRead | null> {
  const raw = await readJsonSafe<unknown>(path);
  const parsed = raw ? BroadReadSchema.safeParse(raw) : null;
  return parsed?.success ? parsed.data : null;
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
      const board = await readJsonSafe<StoredScoreboard>(join(runsDir, repo, runId, "scoreboard.json"));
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
  for (const runId of await olderRunIds(runsDir, repoSlug)) {
    if (runId === excludeRunId) continue;
    const board = await readJsonSafe<StoredScoreboard>(join(slugDir, runId, "scoreboard.json"));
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
    const broadRead = await readBroadJson(join(slugDir, prevId, "broad.json"));
    if (!broadRead) continue;
    const prevBoard = await readJsonSafe<StoredScoreboard>(join(slugDir, prevId, "scoreboard.json"));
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
  const scoreboard = await readJsonSafe<StoredScoreboard>(join(dir, "scoreboard.json"));
  const staticDossier = await readJsonSafe<StaticDossier>(join(dir, "static-dossier.json"));
  const graphSummary = await readJsonSafe<RunDetail["graphSummary"]>(join(dir, "graph-summary.json"));
  let broadRead = await readBroadJson(join(dir, "broad.json"));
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
