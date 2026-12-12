import { mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ProbeEvidence } from "../core/schemas";
import { DEFAULT_MAX_CHUNK_TOKENS, type HealthMap, type StaticDossier } from "../core/schemas";
import { matchesAnyGlob } from "../core/scope";
import { type GraphEdge, summarizeGraph } from "../graph/digest";
import { extractImportEdges } from "../graph/edges";
import { splitAreaIntoChunks } from "../graph/splitter";
import { packForceFedPrompt } from "../llm/prompt-packer";
import { runStaticEngine } from "../static/tools";
import { buildWorkspaceSummary } from "../static/workspace-tree";
import type { EventLog } from "./events";
import type { indexInputs } from "./inputs";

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

// A partial source view has no admissible global verdict. Reserve the gap rather than
// paying per chunk for observations the reducer must discard.
function localQuestions(group: HealthMap["criteria"], hasFiles: boolean) {
  const blocked: Record<string, Record<string, null>> = Object.create(null);
  const assigned = group.flatMap((c) => {
    const checks = c.checks?.filter((ch) => hasFiles && ch.mode !== "global");
    const skipped = c.checks?.filter((ch) => !hasFiles || ch.mode === "global");
    if (skipped?.length) blocked[c.id] = Object.fromEntries(skipped.map((ch) => [ch.id, null]));
    return checks?.length ? [{ ...c, checks }] : [];
  });
  return { blocked, assigned };
}
function unanswered(group: HealthMap["criteria"], answers: Record<string, Record<string, boolean | null>>) {
  return group.map((c) => ({
    ...c,
    checks: c.checks?.filter((ch) => !Object.hasOwn(answers[c.id] ?? {}, ch.id)),
  }));
}

function groupId(count: number, key: string, next: () => string) {
  return count === 1 ? key : next();
}
function fitsScope(paths: string[], packed: { fileCount: number; approxTokens: number }, budget: number) {
  return paths.length > 0 && packed.fileCount === paths.length && packed.approxTokens <= budget;
}
function groupQuestions(criteria: HealthMap["criteria"], index: Awaited<ReturnType<typeof indexInputs>>) {
  const groups = new Map<string[], HealthMap["criteria"]>();
  for (const c of criteria) {
    const parts = Map.groupBy(
      c.checks ?? [],
      (ch) => index.bundles.get(`${c.id}|${ch.id}`) ?? index.scopes.get(c.id),
    );
    for (const [files, checks] of parts) {
      if (!files) throw new Error(`Missing input scope for ${c.id}`);
      const group = groups.get(files) ?? [];
      group.push({ ...c, checks });
      groups.set(files, group);
    }
  }
  return groups;
}
function unavailableChecks(answers: Record<string, Record<string, boolean | null>>) {
  const gaps: Record<string, Record<string, null>> = Object.create(null);
  for (const [id, row] of Object.entries(answers))
    for (const [check, answer] of Object.entries(row))
      if (answer === null) gaps[id] = { ...gaps[id], [check]: null };
  return gaps;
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
    probes?: ProbeEvidence;
    answers: Record<string, Record<string, boolean | null>>;
  },
): Promise<{
  chunksByArea: Record<string, { id: string; fileCount: number; tokens: number }[]>;
  tasks: AreaChunkTask[];
  gaps: Record<string, Record<string, null>>;
}> {
  const chunksByArea: Record<string, { id: string; fileCount: number; tokens: number }[]> = {};
  const tasks: AreaChunkTask[] = [];
  const gaps = unavailableChecks(opts.answers);
  if (!map || opts.staticOnly) return { chunksByArea, tasks, gaps };

  const promptsDir = join(runDir, "prompts");
  await mkdir(promptsDir, { recursive: true });
  const index = opts.index;
  if (!index) return { chunksByArea, tasks, gaps };
  const budget = opts.maxTokensPerChunk ?? DEFAULT_MAX_CHUNK_TOKENS;
  const splitBudget = Math.max(1, budget - Math.min(15000, Math.floor(budget * 0.12)));
  for (const area of map.areas) {
    const criteria = map.criteria.filter(
      (c) => c.area === area.key && c.checks?.some((ch) => !Object.hasOwn(opts.answers[c.id] ?? {}, ch.id)),
    );
    const groups = groupQuestions(unanswered(criteria, opts.answers), index);
    const chunks: { id: string; fileCount: number; tokens: number }[] = [];
    const workspace = area.key === WORKSPACE_AREA;
    const pack = (files: string[], criteria: HealthMap["criteria"], chunkId: string) =>
      packForceFedPrompt({
        repoDir: srcDir,
        chunkId,
        files,
        criteria,
        probes: opts.probes,
        staticFindings: staticDossier.findings,
        includeAllStaticFindings: workspace,
        extraContext: workspace ? buildWorkspaceSummary(tracked) : undefined,
        maxTokens: budget,
      });
    const record = async (
      id: string,
      selected: string[],
      packed: Awaited<ReturnType<typeof pack>>,
      assigned: HealthMap["criteria"],
    ) => {
      await writeFile(join(promptsDir, `${id}.md`), packed.prompt);
      const meta = { fileCount: packed.fileCount, tokens: packed.approxTokens };
      // One oversized piece invalidates coverage even if sibling chunks fit.
      if (meta.tokens > budget)
        for (const c of assigned)
          for (const ch of c.checks ?? []) gaps[c.id] = { ...gaps[c.id], [ch.id]: null };
      chunks.push({ id, ...meta });
      tasks.push({
        area: area.key,
        chunkId: id,
        ...meta,
        prompt: packed.prompt,
        retryPrompt: packed.retryPrompt,
        criteria: assigned,
        files: selected,
        dependencyHash: index.closure(selected),
        budget,
      });
    };
    const packGroup = async (paths: string[], questions: HealthMap["criteria"]) => {
      const idFor = () => `${area.key}#${chunks.length + 1}`;
      const wholeId = groupId(groups.size, area.key, idFor);
      // Check actual fit including rubric and findings before falling back to graph partitions.
      const whole = await pack(paths, questions, wholeId);
      if (fitsScope(paths, whole, budget)) {
        await record(wholeId, paths, whole, questions);
        return;
      }
      const { blocked, assigned } = localQuestions(questions, paths.length > 0);
      for (const [id, row] of Object.entries(blocked)) gaps[id] = { ...gaps[id], ...row };
      if (!assigned.length) return;
      const sized = await Promise.all(
        paths.map(async (path) => ({ path, tokens: Math.ceil((await stat(join(srcDir, path))).size / 4) })),
      );
      const queue = splitAreaIntoChunks(area.key, sized, edges, splitBudget).map((c) => c.files);
      for (let files = queue.shift(); files; files = queue.shift()) {
        const id = idFor();
        const packed = await pack(files, assigned, id);
        const selected = files.slice(0, packed.fileCount);
        if (selected.length < files.length) queue.unshift(files.slice(selected.length));
        await record(id, selected, packed, assigned);
      }
    };

    for (const [paths, group] of groups) await packGroup(paths, group);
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
  return { chunksByArea, tasks, gaps };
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
  const gaps: string[] = [];
  const edges = await extractImportEdges(srcDir, tracked, gaps);
  await writeFile(join(runDir, "imports.json"), JSON.stringify({ edges, gaps }));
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
