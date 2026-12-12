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
import { groupBy, type indexInputs } from "./inputs";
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

export async function prepareAreaChunks(
  srcDir: string,
  runDir: string,
  tracked: readonly string[],
  edges: readonly GraphEdge[],
  map: HealthMap | undefined,
  staticDossier: StaticDossier,
  events: EventLog,
  opts: {
    staticOnly?: boolean;
    maxTokensPerChunk?: number;
    index?: Awaited<ReturnType<typeof indexInputs>>;
    answers: Record<string, Record<string, boolean | null>>;
  },
): Promise<{
  chunksByArea: Record<string, { id: string; fileCount: number; tokens: number }[]>;
  tasks: AreaChunkTask[];
}> {
  const chunksByArea: Record<string, { id: string; fileCount: number; tokens: number }[]> = {};
  const tasks: AreaChunkTask[] = [];
  if (!map || opts.staticOnly) return { chunksByArea, tasks };

  const promptsDir = join(runDir, "prompts");
  await mkdir(promptsDir, { recursive: true });
  const index = opts.index;
  if (!index) return { chunksByArea, tasks };
  const budget = opts.maxTokensPerChunk ?? DEFAULT_MAX_CHUNK_TOKENS;
  const splitBudget = Math.max(1, budget - Math.min(15000, Math.floor(budget * 0.12)));
  for (const area of map.areas) {
    const criteria = map.criteria.filter(
      (c) => c.area === area.key && c.checks?.some((ch) => !Object.hasOwn(opts.answers[c.id] ?? {}, ch.id)),
    );
    const groups = groupBy(criteria, (c) => index.scopes.get(c.id));
    const chunks: { id: string; fileCount: number; tokens: number }[] = [];
    const packGroup = async (paths: string[], group: HealthMap["criteria"]) => {
      const sized = await Promise.all(
        paths.map(async (path) => ({ path, tokens: Math.ceil((await stat(join(srcDir, path))).size / 4) })),
      );
      const queue = splitAreaIntoChunks(area.key, sized, edges, splitBudget).map((c) => c.files);
      const questions = group.map((c) => ({
        ...c,
        checks: c.checks?.filter((ch) => !Object.hasOwn(opts.answers[c.id] ?? {}, ch.id)),
      }));
      const workspace = area.key === WORKSPACE_AREA;
      const nextId = () =>
        groups.size === 1 && !queue.length && !chunks.length ? area.key : `${area.key}#${chunks.length + 1}`;
      for (let files = queue.shift(); files; files = queue.shift()) {
        const id = nextId();
        const packed = await packForceFedPrompt({
          repoDir: srcDir,
          chunkId: id,
          files,
          criteria: questions,
          staticFindings: staticDossier.findings,
          includeAllStaticFindings: workspace,
          extraContext: workspace ? buildWorkspaceSummary(tracked) : undefined,
          maxTokens: budget,
        });
        const selected = files.slice(0, packed.fileCount);
        if (selected.length < files.length) queue.unshift(files.slice(selected.length));
        await writeFile(join(promptsDir, `${id}.md`), packed.prompt);
        const meta = { fileCount: packed.fileCount, tokens: packed.approxTokens };
        chunks.push({ id, ...meta });
        tasks.push({
          area: area.key,
          chunkId: id,
          ...meta,
          prompt: packed.prompt,
          criteria: group,
          files: selected,
          dependencyHash: index.closure(selected),
          budget,
        });
      }
    };
    for (const [paths, group] of groups) if (paths?.length) await packGroup(paths, group);
    chunksByArea[area.key] = chunks;
    if (chunks.length)
      events.emit({
        type: "area.split",
        at: new Date().toISOString(),
        area: area.key,
        totalTokens: chunks.reduce((sum, c) => sum + c.tokens, 0),
        chunks,
      });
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
  const staticDossier = await runStaticEngine(
    srcDir,
    tracked,
    {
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
    },
    map?.exclude,
  );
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
