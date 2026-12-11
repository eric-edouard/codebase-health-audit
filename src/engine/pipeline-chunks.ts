import { mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { matchesAnyGlob } from "../core/batches";
import { DEFAULT_MAX_CHUNK_TOKENS, type HealthMap, type StaticDossier } from "../core/schemas";
import { type GraphEdge, summarizeGraph } from "../graph/digest";
import { extractImportEdges } from "../graph/edges";
import { splitAreaIntoChunks } from "../graph/splitter";
import { packForceFedPrompt } from "../llm/prompt-packer";
import { runStaticEngine } from "../static/tools";
import { buildWorkspaceSummary } from "../static/workspace-tree";
import type { EventLog } from "./events";
import type { AreaChunkTask } from "./scoring";
import { WORKSPACE_AREA } from "./workspace-area";

export function filterMapScope(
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

export async function prepareAreaChunks(
  srcDir: string,
  runDir: string,
  tracked: readonly string[],
  edges: readonly GraphEdge[],
  map: HealthMap | undefined,
  staticDossier: StaticDossier,
  events: EventLog,
  opts: { staticOnly?: boolean; maxTokensPerChunk?: number },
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
    const chunkBudget = opts.maxTokensPerChunk ?? DEFAULT_MAX_CHUNK_TOKENS;
    const splitBudget = Math.max(1, chunkBudget - Math.min(15_000, Math.floor(chunkBudget * 0.12)));
    const chunks = splitAreaIntoChunks(area.key, sized, edges, splitBudget);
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
      const llmCriteria = map.criteria.filter((c) => c.area === area.key && (c.checks?.length ?? 0) > 0);
      if (llmCriteria.length === 0) continue;
      const areaTasks = await packAreaTasks({
        areaKey: area.key,
        srcDir,
        promptsDir,
        chunks,
        criteria: llmCriteria,
        tracked,
        staticFindings: staticDossier.findings,
        maxTokensPerChunk: chunkBudget,
      });
      tasks.push(...areaTasks);
    }
  }
  return { chunksByArea, tasks };
}

export async function runStaticAndGraph(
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
