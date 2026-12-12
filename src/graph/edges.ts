import { readFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";
import { parse } from "@babel/parser";
import { type Node, VISITOR_KEYS } from "@babel/types";
import { testFile } from "../core/quotes";
import type { GraphEdge } from "./digest";

const PY_IMPORT_RE = /^\s*from\s+(\.+[A-Za-z0-9_.]*)\s+import\b/gm;

function resolveRelativeTarget(
  fromFile: string,
  specifier: string,
  fileSet: ReadonlySet<string>,
): string | null {
  const base = normalize(join(dirname(fromFile), specifier)).replaceAll("\\", "/");
  const candidates = [
    base,
    base.replace(/\.js$/, ".ts"),
    base.replace(/\.js$/, ".tsx"),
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

type ImportKind = "type" | "runtime" | "dynamic" | "require";
interface Reference {
  spec: string;
  kind: ImportKind;
  line: number;
}

function isTypeOnly(
  node: Extract<Node, { type: "ImportDeclaration" | "ExportAllDeclaration" | "ExportNamedDeclaration" }>,
) {
  return (
    ("importKind" in node && node.importKind === "type") ||
    ("exportKind" in node && node.exportKind === "type") ||
    ("specifiers" in node &&
      node.specifiers.length > 0 &&
      node.specifiers.every(
        (s) =>
          ("importKind" in s && s.importKind === "type") || ("exportKind" in s && s.exportKind === "type"),
      ))
  );
}
function collect(node: Node, refs: Reference[], file: string, gaps: string[]) {
  const line = node.loc?.start.line ?? 1;
  if (
    node.type === "ImportDeclaration" ||
    node.type === "ExportAllDeclaration" ||
    node.type === "ExportNamedDeclaration"
  ) {
    const typeOnly = isTypeOnly(node);
    if (node.source) refs.push({ spec: node.source.value, kind: typeOnly ? "type" : "runtime", line });
  }
  if (
    node.type === "CallExpression" &&
    (node.callee.type === "Import" || (node.callee.type === "Identifier" && node.callee.name === "require"))
  ) {
    const arg = node.arguments[0];
    if (arg?.type === "StringLiteral")
      refs.push({ spec: arg.value, kind: node.callee.type === "Import" ? "dynamic" : "require", line });
    else gaps.push(`${file}:${line} computed import`);
  }
}
function references(file: string, text: string, gaps: string[]) {
  const refs: Reference[] = [];
  if (file.endsWith(".py")) {
    for (const m of text.matchAll(PY_IMPORT_RE))
      if (m[1]) refs.push({ spec: m[1], kind: "runtime", line: text.slice(0, m.index).split("\n").length });
    return refs;
  }
  const ast = parse(text, {
    sourceType: "unambiguous",
    plugins: [
      "typescript",
      "decorators-legacy",
      ...(/\.[jt]sx?$/.test(file) && !file.endsWith(".ts") ? ["jsx" as const] : []),
    ],
  });
  function visit(node: Node) {
    collect(node, refs, file, gaps);
    for (const key of VISITOR_KEYS[node.type] ?? []) {
      const value = (node as unknown as Record<string, Node | Node[]>)[key];
      if (Array.isArray(value))
        value.forEach((n) => {
          if (n) visit(n);
        });
      else if (value) visit(value);
    }
  }
  visit(ast.program);
  return refs;
}

interface PackageRoot {
  dir: string;
  exports: unknown;
}
async function workspaceRoots(repoDir: string, trackedFiles: readonly string[], gaps: string[]) {
  const roots = new Map<string, PackageRoot | null>();
  for (const file of trackedFiles.filter((f) => /(^|\/)package\.json$/.test(f))) {
    try {
      const { name, exports } = JSON.parse(await readFile(join(repoDir, file), "utf8"));
      if (typeof name === "string" && name)
        roots.set(name, roots.has(name) ? null : { dir: dirname(file), exports });
    } catch {
      gaps.push(`${file} invalid manifest`);
    }
  }
  return roots;
}

// Only direct, literal relative and package subpath imports. No absence proof for arbitrary aliases.
function resolveImport(
  file: string,
  spec: string,
  files: Set<string>,
  roots: Map<string, PackageRoot | null>,
) {
  if (file.endsWith(".py")) return resolvePythonTarget(file, spec, files);
  if (spec.startsWith(".")) return resolveRelativeTarget(file, spec, files);
  const name = spec
    .split("/")
    .slice(0, spec.startsWith("@") ? 2 : 1)
    .join("/");
  if (!roots.has(name)) return undefined;
  const root = roots.get(name);
  if (!root) return null;
  const key = `.${spec.slice(name.length)}`;
  if (root.exports !== undefined) return exportedTarget(root, key, files);
  if (key === ".") return null;
  return resolveRelativeTarget("index.ts", join(root.dir, key), files);
}

// Never fall back to the filesystem when a package restricts its surface.
// Wildcards, arrays and conditions need the actual runtime resolver.
function exportedTarget(root: PackageRoot, key: string, files: Set<string>) {
  const table = root.exports;
  const target =
    table && typeof table === "object" && Object.hasOwn(table, key)
      ? (table as Record<string, unknown>)[key]
      : key === "."
        ? table
        : null;
  if (typeof target !== "string" || !target.startsWith("./") || target.split("/").includes("..")) return null;
  const path = join(root.dir, target);
  return files.has(path) ? path : null;
}

export async function extractImportEdges(
  repoDir: string,
  trackedFiles: readonly string[],
  gaps: string[] = [],
): Promise<GraphEdge[]> {
  const roots = await workspaceRoots(repoDir, trackedFiles, gaps);
  const files = new Set(trackedFiles),
    edges: GraphEdge[] = [];
  for (const file of trackedFiles) {
    if (!/\.(?:[mc]?[jt]sx?|py)$/.test(file)) continue;
    try {
      const refs = references(file, await readFile(join(repoDir, file), "utf8"), gaps);
      const seen = new Map<string, GraphEdge>();
      for (const { spec, kind, line } of refs) {
        const to = resolveImport(file, spec, files, roots);
        if (to === null) gaps.push(`${file}:${line} unresolved ${spec}`);
        if (!to || to === file) continue;
        const prior = seen.get(to);
        if (!prior || prior.kind === "type")
          seen.set(to, { from: file, to, kind, line, test: testFile.test(file) });
      }
      edges.push(...seen.values());
    } catch {
      gaps.push(`${file} unreadable or unsupported syntax`);
    }
  }
  return edges;
}
