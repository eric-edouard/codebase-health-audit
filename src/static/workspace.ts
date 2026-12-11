import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { StaticFinding } from "../core/schemas";

const TS_EXT_RE = /\.[cm]?[jt]sx?$/i;
const TEST_PATH_RE = /(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec|d)\.[cm]?[jt]sx?$/i;
const TYPE_DECL_RE = /^\s*(?:export\s+)?(?:interface|type)\s+([A-Z][A-Za-z0-9_]{5,})\b/;
const COMMON_TYPE_NAMES = new Set([
  "Options",
  "Config",
  "Result",
  "Context",
  "Params",
  "Handler",
  "Payload",
  "Request",
  "Response",
  "Metadata",
]);

/** Collapse a relative source path to its top-level package/source root (e.g. "src", "ui/src", "apps/web/src"). */
function sourceRootOf(relPath: string): string {
  const parts = relPath.split("/");
  const srcIdx = parts.indexOf("src");
  if (srcIdx >= 0) return parts.slice(0, srcIdx + 1).join("/");
  return parts.length > 1 ? (parts[0] ?? ".") : ".";
}

function collectTsSourceRoots(trackedFiles: readonly string[]): string[] {
  const raw = new Set<string>();
  for (const file of trackedFiles) {
    if (!TS_EXT_RE.test(file) || TEST_PATH_RE.test(file)) continue;
    if (/(?:^|\/)(?:vite|vitest|jest|tailwind|postcss|eslint)\.config\.[cm]?[jt]s$/i.test(file)) continue;
    const root = sourceRootOf(file);
    if (root !== ".") raw.add(root);
  }
  const list = [...raw].sort();
  return list.filter((r) => !list.some((other) => other !== r && other.startsWith(`${r}/`)));
}

function parseJsonc(raw: string): Record<string, unknown> | null {
  try {
    const parsed = Bun.JSONC.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function addTsconfigIncludes(baseDir: string, json: Record<string, unknown>, covered: Set<string>): void {
  const includes = Array.isArray(json.include)
    ? json.include.filter((x): x is string => typeof x === "string")
    : [];
  if (includes.length === 0) {
    covered.add(baseDir === "." ? "." : baseDir);
    return;
  }
  for (const inc of includes) {
    const clean = inc
      .replace(/^\.\//, "")
      .replace(/\/?\*\*.*$/, "")
      .replace(/\/\*.*$/, "");
    const joined = baseDir === "." ? clean : clean ? `${baseDir}/${clean}` : baseDir;
    covered.add(joined.replace(/\/$/, "") || ".");
  }
}

async function readTsconfigCoverage(repoDir: string, trackedFiles: readonly string[]): Promise<Set<string>> {
  const covered = new Set<string>();
  const tsconfigs = trackedFiles.filter((f) => /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/.test(f));
  for (const cfgPath of tsconfigs) {
    const raw = await readFile(join(repoDir, cfgPath), "utf8").catch(() => null);
    const json = raw ? parseJsonc(raw) : null;
    if (json) addTsconfigIncludes(dirname(cfgPath), json, covered);
  }
  return covered;
}

function isRootCoveredByPrefix(root: string, prefixes: ReadonlySet<string>): boolean {
  if (prefixes.has(".")) return true;
  for (const p of prefixes) {
    if (root === p || root.startsWith(`${p}/`) || p.startsWith(`${root}/`)) return true;
  }
  return false;
}

function checkLintScriptCoversRoot(script: string, root: string): boolean {
  const biomeMatch = script.match(/biome\s+(?:check|lint)\s+([^&|;]+)/);
  if (!biomeMatch?.[1]) return true;
  const args = biomeMatch[1]
    .trim()
    .split(/\s+/)
    .filter((tok) => !tok.startsWith("-"));
  if (args.length === 0 || args.includes(".")) return true;
  const topDir = root.split("/")[0] ?? root;
  return args.some((a) => a === root || a === topDir || root.startsWith(`${a.replace(/\/$/, "")}/`));
}

function missingGatesForRoot(
  root: string,
  trackedFiles: readonly string[],
  tsconfigDirs: ReadonlySet<string>,
  checkCmd: string,
): string[] {
  const missing: string[] = [];
  const rootTop = root.split("/")[0] ?? root;
  const inRootTsconfig = isRootCoveredByPrefix(root, tsconfigDirs);
  const subCfg = `${rootTop}/tsconfig.json`;
  const hasSubTsconfig = trackedFiles.includes(subCfg);
  const subTsconfigChecked = hasSubTsconfig && checkCmd.includes(subCfg);

  if (!inRootTsconfig && !subTsconfigChecked) missing.push("typecheck (tsconfig)");
  else if (hasSubTsconfig && !subTsconfigChecked && rootTop !== "src") missing.push("typecheck script");
  if (checkCmd && !checkLintScriptCoversRoot(checkCmd, root)) missing.push("lint script");
  return missing;
}

/** Deterministic check for un-gated source roots and missing CI/hook enforcement. */
async function checkGatingCoverage(
  repoDir: string,
  trackedFiles: readonly string[],
): Promise<StaticFinding[]> {
  const findings: StaticFinding[] = [];
  const roots = collectTsSourceRoots(trackedFiles);
  if (roots.length === 0) return findings;

  const pkgRaw = await readFile(join(repoDir, "package.json"), "utf8").catch(() => null);
  const pkg = pkgRaw ? parseJsonc(pkgRaw) : null;
  const scripts = (pkg?.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {}) as Record<
    string,
    unknown
  >;
  const checkCmd = [scripts.check, scripts.lint, scripts.typecheck]
    .filter((v): v is string => typeof v === "string" && v.length > 0)
    .join(" && ");
  const tsconfigDirs = await readTsconfigCoverage(repoDir, trackedFiles);

  for (const root of roots) {
    const missing = missingGatesForRoot(root, trackedFiles, tsconfigDirs, checkCmd);
    if (missing.length > 0) {
      const sampleFile =
        trackedFiles.find((f) => f.startsWith(`${root}/`) && TS_EXT_RE.test(f) && !TEST_PATH_RE.test(f)) ??
        (pkgRaw ? "package.json" : `${root}/`);
      findings.push({
        tool: "gating",
        rule: "gating-coverage",
        angle: "gating",
        file: sampleFile,
        line: 1,
        severity: "error",
        message: `Source root "${root}" is outside automated ${missing.join(" and ")}`,
      });
    }
  }

  const hasGate = trackedFiles.some(
    (f) =>
      f.startsWith(".githooks/") || f.startsWith(".husky/") || /^\.github\/workflows\/.+\.ya?ml$/i.test(f),
  );
  if (!hasGate) {
    findings.push({
      tool: "gating",
      rule: "gating-enforcement",
      angle: "gating",
      file: pkgRaw ? "package.json" : (trackedFiles[0] ?? "."),
      line: 1,
      severity: "warning",
      message: "No CI workflow (.github/workflows/) or git hook (.githooks/, .husky/) enforces checks",
    });
  }

  return findings;
}

function scanFileTypeDecls(
  rel: string,
  text: string,
  byName: Map<string, { file: string; line: number; root: string }[]>,
): void {
  const root = sourceRootOf(rel);
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (/\b(?:import|from)\b/.test(line) || /,\s*$/.test(line.trim())) continue;
    const name = line.match(TYPE_DECL_RE)?.[1];
    if (!name || COMMON_TYPE_NAMES.has(name)) continue;
    const list = byName.get(name) ?? [];
    list.push({ file: rel, line: i + 1, root });
    byName.set(name, list);
  }
}

/** Deterministic scan for exported AND non-exported types/interfaces duplicated across source roots. */
async function checkDuplicateTypes(
  repoDir: string,
  trackedFiles: readonly string[],
): Promise<StaticFinding[]> {
  const byName = new Map<string, { file: string; line: number; root: string }[]>();
  for (const rel of trackedFiles) {
    if (!TS_EXT_RE.test(rel) || TEST_PATH_RE.test(rel)) continue;
    const text = await readFile(join(repoDir, rel), "utf8").catch(() => null);
    if (text) scanFileTypeDecls(rel, text, byName);
  }

  const findings: StaticFinding[] = [];
  for (const [name, hits] of byName) {
    const distinctRoots = new Set(hits.map((h) => h.root));
    if (distinctRoots.size < 2) continue;
    const locs = hits.map((h) => `${h.file}:${h.line}`).join(", ");
    for (const hit of hits) {
      findings.push({
        tool: "gating",
        rule: "duplicate-type",
        angle: "reuse",
        file: hit.file,
        line: hit.line,
        severity: "warning",
        message: `Type "${name}" is hand-duplicated across source roots (${locs})`,
      });
    }
  }
  return findings;
}

/** Run all deterministic zero-token workspace gating & cross-root duplication checks. */
export async function runWorkspaceStaticChecks(
  repoDir: string,
  trackedFiles: readonly string[],
): Promise<StaticFinding[]> {
  const [gating, dupTypes] = await Promise.all([
    checkGatingCoverage(repoDir, trackedFiles),
    checkDuplicateTypes(repoDir, trackedFiles),
  ]);
  return [...gating, ...dupTypes];
}

/** Build a compact directory tree + cross-root finding summary for the workspace area prompt. */
export function buildWorkspaceSummary(trackedFiles: readonly string[]): string {
  const byDir = new Map<string, number>();
  for (const f of trackedFiles) {
    const parts = f.split("/");
    const dir = parts.length <= 1 ? "." : parts.slice(0, Math.min(2, parts.length - 1)).join("/");
    byDir.set(dir, (byDir.get(dir) ?? 0) + 1);
  }
  const treeLines = [...byDir.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dir, count]) => `- ${dir}/ (${count} file${count === 1 ? "" : "s"})`);
  return ["## Repository Folder Structure (compact tree)", ...treeLines].join("\n");
}
