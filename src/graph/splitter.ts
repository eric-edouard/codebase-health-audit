import { dirname } from "node:path";
import { DEFAULT_MAX_CHUNK_TOKENS } from "../core/schemas";
import type { GraphEdge } from "./digest";

interface SizedFile {
  path: string;
  tokens: number;
}

interface AreaChunk {
  id: string;
  files: string[];
  tokens: number;
}

function buildUndirectedAdj(
  files: readonly SizedFile[],
  edges: readonly GraphEdge[],
): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  for (const f of files) adj.set(f.path, new Set());
  for (const e of edges) {
    if (adj.has(e.from) && adj.has(e.to)) {
      adj.get(e.from)?.add(e.to);
      adj.get(e.to)?.add(e.from);
    }
  }
  return adj;
}

function bfsComponent(
  start: string,
  byPath: Map<string, SizedFile>,
  adj: Map<string, Set<string>>,
  visited: Set<string>,
): SizedFile[] {
  const comp: SizedFile[] = [];
  const queue = [start];
  visited.add(start);
  while (queue.length > 0) {
    const curr = queue.shift();
    if (!curr) break;
    const item = byPath.get(curr);
    if (item) comp.push(item);
    for (const nxt of adj.get(curr) ?? []) {
      if (!visited.has(nxt)) {
        visited.add(nxt);
        queue.push(nxt);
      }
    }
  }
  return comp;
}

function groupByConnectedComponent(files: readonly SizedFile[], edges: readonly GraphEdge[]): SizedFile[][] {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const adj = buildUndirectedAdj(files, edges);
  const visited = new Set<string>();
  const components: SizedFile[][] = [];

  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    if (!visited.has(f.path)) {
      components.push(bfsComponent(f.path, byPath, adj, visited));
    }
  }
  return components;
}

/**
 * Partition an oversized area into coherent <= maxTokens chunks so every scorer prompt
 * can be force-fed full file contents without exceeding context limits.
 * Uses graphify dependency communities first, then folder locality.
 */
export function splitAreaIntoChunks(
  areaKey: string,
  files: readonly SizedFile[],
  edges: readonly GraphEdge[],
  maxTokens = DEFAULT_MAX_CHUNK_TOKENS,
): AreaChunk[] {
  const total = files.reduce((sum, f) => sum + Math.min(f.tokens, maxTokens), 0);
  if (total <= maxTokens || files.length <= 1) {
    return [{ id: areaKey, files: files.map((f) => f.path).sort(), tokens: Math.min(total, maxTokens) }];
  }

  const units = groupByConnectedComponent(files, edges).flatMap((comp) => {
    const compTokens = comp.reduce((s, f) => s + f.tokens, 0);
    if (compTokens <= maxTokens) return [comp];
    const byDir = new Map<string, SizedFile[]>();
    for (const f of comp) {
      const d = dirname(f.path);
      const list = byDir.get(d) ?? [];
      list.push(f);
      byDir.set(d, list);
    }
    return [...byDir.values()].flatMap((dirFiles) => {
      const dirTokens = dirFiles.reduce((s, f) => s + f.tokens, 0);
      return dirTokens <= maxTokens ? [dirFiles] : dirFiles.map((f) => [f]);
    });
  });

  units.sort((a, b) => b.reduce((s, f) => s + f.tokens, 0) - a.reduce((s, f) => s + f.tokens, 0));

  const bins: { files: string[]; tokens: number }[] = [];
  for (const unit of units) {
    const unitTokens = unit.reduce((s, f) => s + f.tokens, 0);
    const fit = bins.find((b) => b.tokens + unitTokens <= maxTokens);
    if (fit) {
      fit.files.push(...unit.map((f) => f.path));
      fit.tokens += unitTokens;
    } else {
      bins.push({ files: unit.map((f) => f.path), tokens: unitTokens });
    }
  }

  return bins.map((b, i) => ({
    id: `${areaKey}#${i + 1}`,
    files: b.files.sort(),
    tokens: b.tokens,
  }));
}
