import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { gradeIndex } from "../core/ladder";
import type { MergedCriterion } from "../core/merge";
import {
  type BroadRead,
  BroadReadSchema,
  type CutCandidate,
  type FixPacket,
  type Grade,
  type StaticDossier,
} from "../core/schemas";
import { EventLog } from "./events";
import { finalizeBroadRead } from "./scoring";

export interface StoredScoreboard {
  runId?: string;
  repo?: string;
  at?: string;
  sha: string;
  commitUrl: string | null;
  models?: { scorerA: string | null; scorerB: string | null; broad: string | null };
  areas: Record<string, { passing: number; counted: number; worst: Grade | null }>;
  criteria: MergedCriterion[];
  fixPackets: FixPacket[];
  cuts?: CutCandidate[];
}

interface RunListEntry {
  runId: string;
  repo: string;
  at: string;
  sha: string;
  commitUrl: string | null;
  models?: { scorerA: string | null; scorerB: string | null; broad: string | null };
  passing: number;
  counted: number;
  fixPacketCount: number;
  areas: Record<string, { passing: number; counted: number; worst: Grade | null }>;
  scoredScope?: { areas: string[]; angles: string[] };
  nonAScope?: { areas: string[]; angles: string[] };
}

interface BroadMeta {
  carriedFromRunId?: string;
  carriedFromSha?: string;
  freshCount: number;
  totalCount: number;
}

interface RunDetail {
  runId: string;
  repo: string;
  scoreboard: StoredScoreboard | null;
  staticDossier: StaticDossier | null;
  graphSummary: {
    cycles: string[][];
    twoWayAreaPairs: { a: string; b: string; aToB: number; bToA: number }[];
    callersByFile: Record<string, string[]>;
  } | null;
  broadRead: BroadRead | null;
  broadMeta: BroadMeta | null;
  broadMarkdown: string | null;
  events: Awaited<ReturnType<EventLog["readAll"]>>;
}

interface RunComparison {
  baseRunId: string;
  headRunId: string;
  baseSha: string;
  headSha: string;
  baseCommitUrl: string | null;
  headCommitUrl: string | null;
  passingDelta: number;
  improved: { id: string; area: string; angle: string; from: Grade | null; to: Grade | null }[];
  regressed: { id: string; area: string; angle: string; from: Grade | null; to: Grade | null }[];
  unchanged: number;
}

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

async function readTextSafe(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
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
      runIds = await readdir(join(runsDir, repo));
    } catch {
      continue;
    }
    for (const runId of runIds) {
      const board = await readJsonSafe<StoredScoreboard>(join(runsDir, repo, runId, "scoreboard.json"));
      if (!board) continue;
      const counted = board.criteria.filter((c) => c.counted);
      const passing = counted.filter((c) => c.grade === "A" || c.grade === "B").length;
      const fresh = board.criteria.filter((c) => c.trend !== "carried");
      const nonA = board.criteria.filter((c) => c.grade !== "A");
      entries.push({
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
      });
    }
  }
  return entries.sort((a, b) => b.runId.localeCompare(a.runId));
}

export async function loadLatestScoreboard(
  runsDir: string,
  repoSlug: string,
  excludeRunId?: string,
): Promise<StoredScoreboard | null> {
  const slugDir = join(runsDir, repoSlug);
  let runIds: string[];
  try {
    runIds = (await readdir(slugDir)).sort().reverse();
  } catch {
    return null;
  }
  for (const runId of runIds) {
    if (runId === excludeRunId) continue;
    const board = await readJsonSafe<StoredScoreboard>(join(slugDir, runId, "scoreboard.json"));
    if (board && board.criteria.length > 0) return board;
  }
  return null;
}

async function hydrateCarriedCriteria(
  runsDir: string,
  repoSlug: string,
  runId: string,
  board: StoredScoreboard,
): Promise<StoredScoreboard> {
  const slugDir = join(runsDir, repoSlug);
  let olderIds: string[];
  try {
    olderIds = (await readdir(slugDir))
      .filter((id) => id < runId)
      .sort()
      .reverse()
      .slice(0, 10);
  } catch {
    return board;
  }
  const byId = new Map(board.criteria.map((c) => [c.id, c]));
  for (const prevId of olderIds) {
    const prev = await readJsonSafe<StoredScoreboard>(join(slugDir, prevId, "scoreboard.json"));
    if (!prev) continue;
    for (const c of prev.criteria) {
      if (!byId.has(c.id)) byId.set(c.id, { ...c, trend: "carried" });
    }
  }
  return byId.size === board.criteria.length ? board : { ...board, criteria: [...byId.values()] };
}

async function findCarriedBroadRead(
  runsDir: string,
  repoSlug: string,
  runId: string,
): Promise<{ broadRead: BroadRead; fromRunId: string; fromSha: string } | null> {
  const slugDir = join(runsDir, repoSlug);
  let olderIds: string[];
  try {
    olderIds = (await readdir(slugDir))
      .filter((id) => id < runId)
      .sort()
      .reverse()
      .slice(0, 10);
  } catch {
    return null;
  }
  for (const prevId of olderIds) {
    const raw = await readJsonSafe<unknown>(join(slugDir, prevId, "broad.json"));
    const parsed = raw ? BroadReadSchema.safeParse(raw) : null;
    if (!parsed?.success) continue;
    const prevBoard = await readJsonSafe<StoredScoreboard>(join(slugDir, prevId, "scoreboard.json"));
    return {
      broadRead: finalizeBroadRead(parsed.data),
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
  const rawBoard = await readJsonSafe<StoredScoreboard>(join(dir, "scoreboard.json"));
  const scoreboard = rawBoard ? await hydrateCarriedCriteria(runsDir, repoSlug, runId, rawBoard) : null;
  const staticDossier = await readJsonSafe<StaticDossier>(join(dir, "static-dossier.json"));
  const graphSummary = await readJsonSafe<RunDetail["graphSummary"]>(join(dir, "graph-summary.json"));
  const rawBroad = await readJsonSafe<unknown>(join(dir, "broad.json"));
  const parsedBroad = rawBroad ? BroadReadSchema.safeParse(rawBroad) : null;
  let broadRead: BroadRead | null = parsedBroad?.success ? finalizeBroadRead(parsedBroad.data) : null;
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

  const broadMarkdown = await readTextSafe(join(dir, "broad.md"));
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
    broadMarkdown,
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
