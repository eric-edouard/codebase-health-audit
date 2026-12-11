import { readFile } from "node:fs/promises";
import { dirname, extname, join, normalize } from "node:path";
import type { GraphEdge } from "./digest";

const TS_IMPORT_RE = /(?:from|import)\s+["'](\.[^"']+)["']|require\(\s*["'](\.[^"']+)["']\s*\)/g;
const PY_IMPORT_RE = /^\s*from\s+(\.+[A-Za-z0-9_.]*)\s+import\b/gm;

function resolveRelativeTarget(
  fromFile: string,
  specifier: string,
  fileSet: ReadonlySet<string>,
): string | null {
  const base = normalize(join(dirname(fromFile), specifier)).replaceAll("\\", "/");
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
    `${base}/index.js`,
  ];
  for (const cand of candidates) {
    if (fileSet.has(cand)) return cand;
  }
  return null;
}

function resolvePythonTarget(
  fromFile: string,
  specifier: string,
  fileSet: ReadonlySet<string>,
): string | null {
  const dots = specifier.match(/^\.+/)?.[0].length ?? 0;
  const rest = specifier.slice(dots).replaceAll(".", "/");
  let dir = dirname(fromFile);
  for (let i = 1; i < dots; i++) dir = dirname(dir);
  const base = normalize(rest ? join(dir, rest) : dir).replaceAll("\\", "/");
  for (const cand of [`${base}.py`, `${base}/__init__.py`]) {
    if (fileSet.has(cand)) return cand;
  }
  return null;
}

function extractFileEdges(file: string, text: string, fileSet: ReadonlySet<string>): GraphEdge[] {
  const ext = extname(file).toLowerCase();
  const isTs = ext === ".ts" || ext === ".tsx" || ext === ".js" || ext === ".jsx";
  const regex = isTs ? TS_IMPORT_RE : ext === ".py" ? PY_IMPORT_RE : null;
  if (!regex) return [];

  const seen = new Set<string>();
  const out: GraphEdge[] = [];
  for (const m of text.matchAll(regex)) {
    const spec = m[1] ?? m[2];
    if (!spec) continue;
    const target = isTs
      ? resolveRelativeTarget(file, spec, fileSet)
      : resolvePythonTarget(file, spec, fileSet);
    if (target && target !== file && !seen.has(target)) {
      seen.add(target);
      out.push({ from: file, to: target });
    }
  }
  return out;
}

/**
 * Extract intra-repo import edges across TS/JS and Python source files.
 * Zero external dependencies — feeds Tarjan SCC cycle detection, two-way area pairs,
 * community-aware chunk splitting, and Fix Packet caller blast radius.
 */
export async function extractImportEdges(
  repoDir: string,
  trackedFiles: readonly string[],
): Promise<GraphEdge[]> {
  const fileSet = new Set(trackedFiles);
  const edges: GraphEdge[] = [];

  for (const file of trackedFiles) {
    let text: string;
    try {
      text = await readFile(join(repoDir, file), "utf8");
    } catch {
      continue;
    }
    edges.push(...extractFileEdges(file, text, fileSet));
  }
  return edges;
}
