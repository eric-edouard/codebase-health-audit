import { mkdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { buildFixPackets, formatFixPacketMarkdown } from "../core/batches";
import { areaPassRatio } from "../core/ladder";
import { type MergedCriterion, mergeCriterion } from "../core/merge";
import type { HealthMap, StaticDossier } from "../core/schemas";
import {
  createWorktreeSnapshot,
  filterSourceFiles,
  listTrackedFiles,
  removeWorktreeSnapshot,
  resolveCommitUrl,
  resolveHeadSha,
} from "../git/snapshot";
import { summarizeGraph } from "../graph/digest";
import { splitAreaIntoChunks } from "../graph/splitter";
import { packForceFedPrompt } from "../llm/prompt-packer";
import { runStaticEngine } from "../static/tools";
import { EventLog } from "./events";

interface RunOptions {
  repo: string;
  ref?: string;
  runsDir?: string;
  staticOnly?: boolean;
  maxTokensPerChunk?: number;
  map?: HealthMap;
}

interface RunOutcome {
  runId: string;
  runDir: string;
  sha: string;
  commitUrl: string | null;
  staticDossier: StaticDossier;
  chunksByArea: Record<string, { id: string; fileCount: number; tokens: number }[]>;
  passing: number;
  counted: number;
  fixPacketCount: number;
}

function defaultRunsDir(): string {
  return process.env.HEALTH_RUNS_DIR ?? join(homedir(), ".local/share/codebase-health-audit");
}

function matchesScope(file: string, globs: readonly string[]): boolean {
  return globs.some((g) => {
    const re = new RegExp(
      `^${g
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*\*/g, ".*")
        .replace(/\*/g, "[^/]*")}$`,
    );
    return re.test(file);
  });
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

async function prepareAreaChunks(
  srcDir: string,
  runDir: string,
  tracked: readonly string[],
  map: HealthMap | undefined,
  staticDossier: StaticDossier,
  events: EventLog,
  opts: RunOptions,
): Promise<Record<string, { id: string; fileCount: number; tokens: number }[]>> {
  const chunksByArea: Record<string, { id: string; fileCount: number; tokens: number }[]> = {};
  if (!map) return chunksByArea;

  const promptsDir = join(runDir, "prompts");
  if (!opts.staticOnly) await mkdir(promptsDir, { recursive: true });

  for (const area of map.areas) {
    if (area.scope.length === 0) continue;
    const areaFiles = tracked.filter((f) => matchesScope(f, area.scope));
    const sized = await measureFiles(srcDir, areaFiles);
    const chunks = splitAreaIntoChunks(area.key, sized, [], opts.maxTokensPerChunk ?? 350_000);
    chunksByArea[area.key] = chunks.map((c) => ({ id: c.id, fileCount: c.files.length, tokens: c.tokens }));

    if (chunks.length > 1) {
      await events.emit({
        type: "area.split",
        at: new Date().toISOString(),
        area: area.key,
        totalTokens: sized.reduce((s, f) => s + f.tokens, 0),
        chunks: chunksByArea[area.key] ?? [],
      });
    }

    if (!opts.staticOnly) {
      const areaCriteria = map.criteria.filter((c) => c.area === area.key);
      for (const chunk of chunks) {
        const packed = await packForceFedPrompt({
          repoDir: srcDir,
          chunkId: chunk.id,
          files: chunk.files,
          criteria: areaCriteria,
          staticFindings: staticDossier.findings,
          maxTokens: opts.maxTokensPerChunk,
        });
        await writeFile(join(promptsDir, `${chunk.id}.md`), packed.prompt, "utf8");
      }
    }
  }
  return chunksByArea;
}

async function writeScoreboardAndPackets(
  runDir: string,
  sha: string,
  commitUrl: string | null,
  map: HealthMap | undefined,
): Promise<{ passing: number; counted: number; fixPacketCount: number }> {
  const graph = summarizeGraph([], () => null);
  const merged: MergedCriterion[] = (map?.criteria ?? []).map(
    (criterion) =>
      mergeCriterion({
        criterion,
        staticAnswers: {},
        rawA: null,
        rawB: null,
        rulings: {},
        previousGrade: null,
      }).record,
  );

  const areaStats = Object.fromEntries(
    (map?.areas ?? []).map((a) => [a.key, areaPassRatio(merged.filter((c) => c.area === a.key))]),
  );
  const counted = merged.filter((c) => c.counted);
  const passing = counted.filter((c) => c.grade === "A" || c.grade === "B").length;
  const packets = buildFixPackets(merged, map?.hubs ?? [], graph.callersByFile);

  if (packets.length > 0) {
    const batchDir = join(runDir, "batches");
    await mkdir(batchDir, { recursive: true });
    for (const packet of packets) {
      await writeFile(join(batchDir, `${packet.id}.md`), formatFixPacketMarkdown(packet), "utf8");
    }
  }

  await writeFile(
    join(runDir, "scoreboard.json"),
    JSON.stringify({ sha, commitUrl, areas: areaStats, criteria: merged, fixPackets: packets }, null, 2),
  );
  return { passing, counted: counted.length, fixPacketCount: packets.length };
}

/**
 * Code-driven audit pipeline (zero LLM runner, zero early orchestrator):
 * 1. Detached git snapshot + 1-click commit URL
 * 2. Parallel zero-pollution ephemeral static engine
 * 3. Binary/vendored exclusion + graph-aware area splitting (<=350k tokens/chunk) + force-fed prompts
 * 4. Scoreboard + 1-PR Agent Fix Packets + append-only events.jsonl stream
 */
export async function runAuditPipeline(opts: RunOptions): Promise<RunOutcome> {
  const sha = await resolveHeadSha(opts.repo, opts.ref ?? "HEAD");
  const commitUrl = await resolveCommitUrl(opts.repo, sha);
  const slug = opts.map?.repo ?? opts.repo.split("/").filter(Boolean).pop() ?? "repo";
  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const runDir = join(opts.runsDir ?? defaultRunsDir(), slug, runId);
  const srcDir = join(runDir, "src");

  await mkdir(runDir, { recursive: true });
  const events = new EventLog(join(runDir, "events.jsonl"));

  await createWorktreeSnapshot(opts.repo, srcDir, sha);
  try {
    const tracked = filterSourceFiles(await listTrackedFiles(srcDir));
    const areaKeys = opts.map?.areas.map((a) => a.key) ?? ["repo"];

    await events.emit({
      type: "run.started",
      at: new Date().toISOString(),
      runId,
      repo: slug,
      sha,
      commitUrl,
      areas: areaKeys,
    });

    const staticDossier = await runStaticEngine(srcDir, tracked, {
      onToolStart: (tool) => {
        void events.emit({ type: "static.tool.started", at: new Date().toISOString(), tool });
      },
      onToolDone: (toolRun) => {
        void events.emit({
          type: "static.tool.done",
          at: new Date().toISOString(),
          tool: toolRun.tool,
          status: toolRun.status,
          durationMs: toolRun.durationMs,
          findingCount: toolRun.findingCount,
          reason: toolRun.reason,
        });
      },
    });
    await writeFile(join(runDir, "static-dossier.json"), JSON.stringify(staticDossier, null, 2));

    const chunksByArea = await prepareAreaChunks(
      srcDir,
      runDir,
      tracked,
      opts.map,
      staticDossier,
      events,
      opts,
    );
    const { passing, counted, fixPacketCount } = await writeScoreboardAndPackets(
      runDir,
      sha,
      commitUrl,
      opts.map,
    );

    await events.emit({
      type: "run.done",
      at: new Date().toISOString(),
      passing,
      counted,
      unruled: 0,
    });

    return { runId, runDir, sha, commitUrl, staticDossier, chunksByArea, passing, counted, fixPacketCount };
  } finally {
    await removeWorktreeSnapshot(opts.repo, srcDir);
  }
}
