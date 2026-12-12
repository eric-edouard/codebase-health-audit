export interface GraphEdge {
  kind?: "type" | "runtime" | "dynamic" | "require";
  line?: number;
  test?: boolean;
  from: string;
  to: string;
}

interface TwoWayPair {
  a: string;
  b: string;
  aToB: number;
  bToA: number;
  exampleAtoB: GraphEdge;
  exampleBtoA: GraphEdge;
}

interface GraphSummary {
  cycles: string[][];
  twoWayAreaPairs: TwoWayPair[];
  callersByFile: Record<string, string[]>;
}

function buildAdjacency(edges: readonly GraphEdge[]): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  for (const e of edges) {
    if (e.from === e.to) continue;
    const set = adj.get(e.from) ?? new Set<string>();
    set.add(e.to);
    adj.set(e.from, set);
  }
  return adj;
}

function popScc(stack: string[], onStack: Set<string>, root: string): string[] {
  const comp: string[] = [];
  while (stack.length > 0) {
    const w = stack.pop();
    if (!w) break;
    onStack.delete(w);
    comp.push(w);
    if (w === root) break;
  }
  return comp;
}

/** Recursive Tarjan's Strongly Connected Components (2+ nodes = import cycle). */
function findImportCycles(edges: readonly GraphEdge[]): string[][] {
  const adj = buildAdjacency(edges);
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  let nextIdx = 0;

  const strongConnect = (v: string): void => {
    index.set(v, nextIdx);
    low.set(v, nextIdx);
    nextIdx++;
    stack.push(v);
    onStack.add(v);

    for (const w of [...(adj.get(v) ?? [])].sort()) {
      if (!index.has(w)) {
        strongConnect(w);
        low.set(v, Math.min(low.get(v) ?? 0, low.get(w) ?? 0));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v) ?? 0, index.get(w) ?? 0));
      }
    }

    if (low.get(v) === index.get(v)) {
      const comp = popScc(stack, onStack, v);
      if (comp.length > 1) cycles.push(comp.sort());
    }
  };

  for (const root of [...adj.keys()].sort()) {
    if (!index.has(root)) strongConnect(root);
  }
  return cycles.sort((a, b) => b.length - a.length || (a[0] ?? "").localeCompare(b[0] ?? ""));
}

function collectTwoWayPairs(cross: Map<string, GraphEdge[]>): TwoWayPair[] {
  const pairs: TwoWayPair[] = [];
  const seen = new Set<string>();
  for (const [key, ab] of cross.entries()) {
    const [a, b] = key.split("->");
    if (!a || !b) continue;
    const [first, second] = a < b ? [a, b] : [b, a];
    const pairKey = `${first}<->${second}`;
    if (seen.has(pairKey)) continue;
    const rev = cross.get(`${b}->${a}`);
    if (!rev) continue;
    seen.add(pairKey);

    const fwd = a === first ? ab : rev;
    const bwd = a === first ? rev : ab;
    const exFwd = fwd[0];
    const exBwd = bwd[0];
    if (exFwd && exBwd) {
      pairs.push({
        a: first,
        b: second,
        aToB: fwd.length,
        bToA: bwd.length,
        exampleAtoB: exFwd,
        exampleBtoA: exBwd,
      });
    }
  }
  return pairs;
}

export function summarizeGraph(
  edges: readonly GraphEdge[],
  areaOf: (file: string) => string | null,
): GraphSummary {
  edges = edges.filter((e) => !e.test && e.kind !== "type");
  const callersByFile: Record<string, string[]> = {};
  const cross = new Map<string, GraphEdge[]>();

  for (const e of edges) {
    if (e.from === e.to) continue;
    const callers = callersByFile[e.to] ?? [];
    if (!callers.includes(e.from)) callers.push(e.from);
    callersByFile[e.to] = callers;

    const a = areaOf(e.from);
    const b = areaOf(e.to);
    if (a && b && a !== b) {
      const key = `${a}->${b}`;
      const list = cross.get(key) ?? [];
      list.push(e);
      cross.set(key, list);
    }
  }

  for (const k of Object.keys(callersByFile)) {
    callersByFile[k]?.sort();
  }

  return {
    cycles: findImportCycles(edges),
    twoWayAreaPairs: collectTwoWayPairs(cross),
    callersByFile,
  };
}
