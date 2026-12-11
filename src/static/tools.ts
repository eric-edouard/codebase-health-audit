import { extname } from "node:path";
import type { StaticDossier, StaticFinding, StaticToolRun } from "../core/schemas";
import { runCommand, runPool } from "./exec";

export function detectLanguages(files: readonly string[]): string[] {
  const langs = new Set<string>();
  for (const f of files) {
    const ext = extname(f).toLowerCase();
    if (ext === ".ts" || ext === ".tsx" || ext === ".js" || ext === ".jsx") langs.add("typescript");
    else if (ext === ".swift") langs.add("swift");
    else if (ext === ".py") langs.add("python");
  }
  return [...langs].sort();
}

interface ToolSpec {
  name: string;
  languages: readonly string[];
  command: (repo: string) => readonly string[];
  parse: (stdout: string) => StaticFinding[];
  timeoutMs?: number;
}

function parseJsonSafe(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseBiomeFindings(stdout: string): StaticFinding[] {
  const parsed = parseJsonSafe(stdout) as { diagnostics?: Array<Record<string, unknown>> } | null;
  const diags = parsed?.diagnostics ?? [];
  const out: StaticFinding[] = [];
  for (const d of diags) {
    const loc = d.location as { path?: { file?: string }; span?: [number, number] } | undefined;
    const file = loc?.path?.file;
    if (!file) continue;
    out.push({
      tool: "biome",
      rule: String(d.category ?? "lint"),
      angle: "structure",
      file,
      line: 1,
      severity: d.severity === "error" ? "error" : "warning",
      message: String(d.description ?? d.message ?? "biome diagnostic"),
    });
  }
  return out;
}

function parseJsonArray(raw: string): Record<string, unknown>[] {
  const parsed = parseJsonSafe(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null);
}

function parseRuffFindings(stdout: string): StaticFinding[] {
  return parseJsonArray(stdout)
    .map((item) => ({
      tool: "ruff",
      rule: String(item.code ?? "ruff"),
      angle: "structure" as const,
      file: String(item.filename ?? ""),
      line: Math.max(1, Number((item.location as { row?: number } | undefined)?.row ?? 1)),
      severity: "warning" as const,
      message: String(item.message ?? "ruff finding"),
    }))
    .filter((f) => f.file.length > 0);
}

function parseSwiftLintFindings(stdout: string): StaticFinding[] {
  return parseJsonArray(stdout)
    .map((item) => ({
      tool: "swiftlint",
      rule: String(item.rule_id ?? "swiftlint"),
      angle: "native" as const,
      file: String(item.file ?? ""),
      line: Math.max(1, Number(item.line ?? 1)),
      severity: item.severity === "Error" ? ("error" as const) : ("warning" as const),
      message: String(item.reason ?? "swiftlint finding"),
    }))
    .filter((f) => f.file.length > 0);
}

const TOOL_SPECS: readonly ToolSpec[] = [
  {
    name: "biome",
    languages: ["typescript"],
    command: () => ["bunx", "@biomejs/biome", "check", "--reporter=json", "."],
    parse: parseBiomeFindings,
    timeoutMs: 30_000,
  },
  {
    name: "fallow",
    languages: ["typescript"],
    command: () => ["bunx", "fallow", "health", "--format", "json"],
    parse: () => [],
    timeoutMs: 45_000,
  },
  {
    name: "oxlint",
    languages: ["typescript"],
    command: () => ["bunx", "oxlint", "--format", "json", "."],
    parse: () => [],
    timeoutMs: 30_000,
  },
  {
    name: "swiftlint",
    languages: ["swift"],
    command: () => ["swiftlint", "lint", "--reporter", "json", "--quiet"],
    parse: parseSwiftLintFindings,
    timeoutMs: 45_000,
  },
  {
    name: "ruff",
    languages: ["python"],
    command: () => ["uvx", "ruff", "check", "--output-format", "json", "."],
    parse: parseRuffFindings,
    timeoutMs: 30_000,
  },
];

async function hasBinary(cmd: string): Promise<boolean> {
  const res = await runCommand(["which", cmd], { timeoutMs: 3_000 });
  return res.exitCode === 0;
}

interface StaticEngineCallbacks {
  onToolStart?: (tool: string) => void;
  onToolDone?: (run: StaticToolRun) => void;
}

/**
 * Run all applicable ephemeral static tools in parallel against a snapshot directory.
 * Zero global installs, zero writes to the target repo.
 */
export async function runStaticEngine(
  repoDir: string,
  trackedFiles: readonly string[],
  callbacks: StaticEngineCallbacks = {},
): Promise<StaticDossier> {
  const languages = detectLanguages(trackedFiles);
  const findings: StaticFinding[] = [];

  const runs = await runPool(TOOL_SPECS, 4, async (spec): Promise<StaticToolRun> => {
    const applies = spec.languages.some((l) => languages.includes(l));
    if (!applies) {
      const skipped: StaticToolRun = {
        tool: spec.name,
        status: "skipped",
        durationMs: 0,
        findingCount: 0,
        reason: `no ${spec.languages.join("/")} files`,
      };
      callbacks.onToolDone?.(skipped);
      return skipped;
    }

    const argv = spec.command(repoDir);
    const bin = argv[0] ?? "";
    if (!(await hasBinary(bin))) {
      const skipped: StaticToolRun = {
        tool: spec.name,
        status: "skipped",
        durationMs: 0,
        findingCount: 0,
        reason: `${bin} not available`,
      };
      callbacks.onToolDone?.(skipped);
      return skipped;
    }

    callbacks.onToolStart?.(spec.name);
    const res = await runCommand(argv, { cwd: repoDir, timeoutMs: spec.timeoutMs ?? 30_000 });
    const parsed = spec.parse(res.stdout);
    findings.push(...parsed);

    const failed = res.timedOut || (res.exitCode !== 0 && res.exitCode !== 1 && parsed.length === 0);
    const summary: StaticToolRun = {
      tool: spec.name,
      status: failed ? "failed" : "done",
      durationMs: res.durationMs,
      findingCount: parsed.length,
      ...(failed ? { reason: res.stderr.trim().slice(0, 200) || `exit ${res.exitCode}` } : {}),
    };
    callbacks.onToolDone?.(summary);
    return summary;
  });

  return {
    generatedAt: new Date().toISOString(),
    languages,
    tools: runs,
    findings,
  };
}
