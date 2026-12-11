import { readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { z } from "zod";
import type { StaticDossier, StaticFinding, StaticToolRun } from "../core/schemas";
import { runCommand, runPool } from "./exec";

// fallow-ignore-next-line unused-export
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

const BiomeReportSchema = z.object({
  diagnostics: z
    .array(
      z.object({
        category: z.string().optional(),
        severity: z.string().optional(),
        description: z.string().optional(),
        location: z
          .object({
            path: z.object({ file: z.string().optional() }).optional(),
            span: z.tuple([z.number(), z.number()]).nullable().optional(),
          })
          .optional(),
      }),
    )
    .default([]),
});

const OxlintReportSchema = z.object({
  diagnostics: z
    .array(
      z.object({
        code: z.string().optional(),
        severity: z.string().optional(),
        message: z.string().optional(),
        filename: z.string().optional(),
        labels: z
          .array(
            z.object({
              span: z.object({ line: z.number().optional(), offset: z.number().optional() }).optional(),
            }),
          )
          .default([]),
      }),
    )
    .default([]),
});

const FallowDeadCodeSchema = z.object({
  unused_files: z.array(z.object({ path: z.string() })).default([]),
  unused_exports: z
    .array(z.object({ path: z.string(), export_name: z.string(), line: z.number().optional() }))
    .default([]),
  unused_types: z
    .array(z.object({ path: z.string(), export_name: z.string(), line: z.number().optional() }))
    .default([]),
  boundary_violations: z
    .array(
      z.object({
        from_path: z.string(),
        to_path: z.string(),
        line: z.number().optional(),
      }),
    )
    .default([]),
});

const RuffReportSchema = z.array(
  z.object({
    code: z.string().optional(),
    filename: z.string(),
    message: z.string().optional(),
    location: z.object({ row: z.number().optional() }).optional(),
  }),
);

const SwiftLintReportSchema = z.array(
  z.object({
    rule_id: z.string().optional(),
    file: z.string(),
    line: z.number().optional(),
    severity: z.string().optional(),
    reason: z.string().optional(),
  }),
);

interface ToolSpec {
  name: string;
  languages: readonly string[];
  command: (repo: string) => readonly string[];
  parse: (stdout: string, repoDir: string) => StaticFinding[];
  timeoutMs?: number;
}

function parseJsonSafe(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.search(/[{[]/);
    if (start <= 0) return null;
    try {
      return JSON.parse(trimmed.slice(start));
    } catch {
      return null;
    }
  }
}

function byteOffsetToLine(
  repoDir: string,
  relPath: string,
  offset: number,
  cache: Map<string, string>,
): number {
  let content = cache.get(relPath);
  if (content === undefined) {
    try {
      content = readFileSync(join(repoDir, relPath), "utf8");
    } catch {
      content = "";
    }
    cache.set(relPath, content);
  }
  if (!content || offset <= 0) return 1;
  const slice = Buffer.from(content, "utf8").subarray(0, offset).toString("utf8");
  return slice.split("\n").length;
}

// fallow-ignore-next-line unused-export
export function parseBiomeFindings(stdout: string, repoDir: string): StaticFinding[] {
  const parsed = BiomeReportSchema.safeParse(parseJsonSafe(stdout));
  if (!parsed.success) return [];
  const cache = new Map<string, string>();
  const out: StaticFinding[] = [];
  for (const d of parsed.data.diagnostics) {
    const file = d.location?.path?.file;
    if (!file) continue;
    const offset = d.location?.span?.[0] ?? 0;
    const line = byteOffsetToLine(repoDir, file, offset, cache);
    out.push({
      tool: "biome",
      rule: d.category ?? "lint",
      angle: "structure",
      file,
      line: Math.max(1, line),
      severity: d.severity === "error" ? "error" : "warning",
      message: d.description ?? "biome diagnostic",
    });
  }
  return out;
}

// fallow-ignore-next-line unused-export
export function parseOxlintFindings(stdout: string): StaticFinding[] {
  const parsed = OxlintReportSchema.safeParse(parseJsonSafe(stdout));
  if (!parsed.success) return [];
  return parsed.data.diagnostics
    .filter((d): d is typeof d & { filename: string } => Boolean(d.filename))
    .map((d) => ({
      tool: "oxlint",
      rule: d.code ?? "oxlint",
      angle: d.code?.includes("security") ? ("security" as const) : ("reliability" as const),
      file: d.filename,
      line: Math.max(1, d.labels[0]?.span?.line ?? 1),
      severity: d.severity === "error" ? ("error" as const) : ("warning" as const),
      message: d.message ?? "oxlint diagnostic",
    }));
}

// fallow-ignore-next-line unused-export
export function parseFallowFindings(stdout: string): StaticFinding[] {
  const parsed = FallowDeadCodeSchema.safeParse(parseJsonSafe(stdout));
  if (!parsed.success) return [];
  const out: StaticFinding[] = [];
  for (const f of parsed.data.unused_files) {
    out.push({
      tool: "fallow",
      rule: "unused-file",
      angle: "modularity",
      file: f.path,
      line: 1,
      severity: "warning",
      message: `Unused file: ${f.path}`,
    });
  }
  for (const e of parsed.data.unused_exports) {
    out.push({
      tool: "fallow",
      rule: "unused-export",
      angle: "modularity",
      file: e.path,
      line: Math.max(1, e.line ?? 1),
      severity: "warning",
      message: `Unused export: ${e.export_name}`,
    });
  }
  for (const t of parsed.data.unused_types) {
    out.push({
      tool: "fallow",
      rule: "unused-type",
      angle: "modularity",
      file: t.path,
      line: Math.max(1, t.line ?? 1),
      severity: "info",
      message: `Unused type export: ${t.export_name}`,
    });
  }
  for (const v of parsed.data.boundary_violations) {
    out.push({
      tool: "fallow",
      rule: "boundary-violation",
      angle: "structure",
      file: v.from_path,
      line: Math.max(1, v.line ?? 1),
      severity: "error",
      message: `Boundary violation importing ${v.to_path}`,
    });
  }
  return out;
}

function parseRuffFindings(stdout: string): StaticFinding[] {
  const parsed = RuffReportSchema.safeParse(parseJsonSafe(stdout));
  if (!parsed.success) return [];
  return parsed.data
    .filter((item) => item.filename.length > 0)
    .map((item) => ({
      tool: "ruff",
      rule: item.code ?? "ruff",
      angle: "structure" as const,
      file: item.filename,
      line: Math.max(1, item.location?.row ?? 1),
      severity: "warning" as const,
      message: item.message ?? "ruff finding",
    }));
}

function parseSwiftLintFindings(stdout: string): StaticFinding[] {
  const parsed = SwiftLintReportSchema.safeParse(parseJsonSafe(stdout));
  if (!parsed.success) return [];
  return parsed.data
    .filter((item) => item.file.length > 0)
    .map((item) => ({
      tool: "swiftlint",
      rule: item.rule_id ?? "swiftlint",
      angle: "native" as const,
      file: item.file,
      line: Math.max(1, item.line ?? 1),
      severity: item.severity === "Error" ? ("error" as const) : ("warning" as const),
      message: item.reason ?? "swiftlint finding",
    }));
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
    command: () => ["bunx", "fallow", "dead-code", "--format", "json"],
    parse: (stdout) => parseFallowFindings(stdout),
    timeoutMs: 30_000,
  },
  {
    name: "oxlint",
    languages: ["typescript"],
    command: () => ["bunx", "oxlint", "--format", "json", "."],
    parse: (stdout) => parseOxlintFindings(stdout),
    timeoutMs: 30_000,
  },
  {
    name: "swiftlint",
    languages: ["swift"],
    command: () => ["swiftlint", "lint", "--reporter", "json", "--quiet"],
    parse: (stdout) => parseSwiftLintFindings(stdout),
    timeoutMs: 45_000,
  },
  {
    name: "ruff",
    languages: ["python"],
    command: () => ["uvx", "ruff", "check", "--output-format", "json", "."],
    parse: (stdout) => parseRuffFindings(stdout),
    timeoutMs: 30_000,
  },
];

interface StaticEngineCallbacks {
  onToolStart?: (tool: string, command: string) => void;
  onToolDone?: (run: StaticToolRun, sampleFindings: string[]) => void;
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
      callbacks.onToolDone?.(skipped, []);
      return skipped;
    }

    const argv = spec.command(repoDir);
    const bin = argv[0] ?? "";
    if (!Bun.which(bin)) {
      const skipped: StaticToolRun = {
        tool: spec.name,
        status: "skipped",
        durationMs: 0,
        findingCount: 0,
        reason: `${bin} not available`,
      };
      callbacks.onToolDone?.(skipped, []);
      return skipped;
    }

    callbacks.onToolStart?.(spec.name, argv.join(" "));
    const res = await runCommand(argv, { cwd: repoDir, timeoutMs: spec.timeoutMs ?? 30_000 });
    const parsed = spec.parse(res.stdout, repoDir);
    findings.push(...parsed);

    const failed = res.timedOut || (res.exitCode !== 0 && res.exitCode !== 1 && parsed.length === 0);
    const summary: StaticToolRun = {
      tool: spec.name,
      status: failed ? "failed" : "done",
      durationMs: res.durationMs,
      findingCount: parsed.length,
      ...(failed ? { reason: res.stderr.trim().slice(0, 200) || `exit ${res.exitCode}` } : {}),
    };
    const samples = parsed.slice(0, 3).map((f) => `${f.file}:${f.line} [${f.rule}] ${f.message}`);
    callbacks.onToolDone?.(summary, samples);
    return summary;
  });

  return {
    generatedAt: new Date().toISOString(),
    languages,
    tools: runs,
    findings,
  };
}
