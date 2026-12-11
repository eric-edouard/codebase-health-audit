import { readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { z } from "zod";
import type { StaticFinding } from "../core/schemas";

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

/** Extract the first valid JSON value from CLI/LLM text (handles markdown code fences and leading banners). */
export function extractJsonFromText(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Empty JSON output");
  const fenced = trimmed.match(/```(?:json)?\s*\n([\s\S]*?)\n```/);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.search(/[{[]/);
    const end = Math.max(candidate.lastIndexOf("}"), candidate.lastIndexOf("]"));
    if (start >= 0 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error("Response did not contain valid JSON");
  }
}

function parseJsonSafe(raw: string): unknown {
  try {
    return extractJsonFromText(raw);
  } catch {
    return null;
  }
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
    .array(z.object({ from_path: z.string(), to_path: z.string(), line: z.number().optional() }))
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

const FallowDupesSchema = z.object({
  clone_groups: z
    .array(
      z.object({
        instances: z
          .array(
            z.object({
              file: z.string(),
              start_line: z.number().optional(),
              end_line: z.number().optional(),
            }),
          )
          .default([]),
      }),
    )
    .default([]),
});

export function parseFallowDupesFindings(stdout: string): StaticFinding[] {
  const parsed = FallowDupesSchema.safeParse(parseJsonSafe(stdout));
  if (!parsed.success) return [];
  const out: StaticFinding[] = [];
  for (const group of parsed.data.clone_groups) {
    if (group.instances.length < 2) continue;
    const locations = group.instances.map((i) => `${i.file}:${i.start_line ?? 1}`).join(", ");
    for (const inst of group.instances) {
      out.push({
        tool: "fallow-dupes",
        rule: "duplicate",
        angle: "reuse",
        file: inst.file,
        line: Math.max(1, inst.start_line ?? 1),
        severity: "warning",
        message: `Duplicated code block across ${locations}`,
      });
    }
  }
  return out;
}

export function parseRuffFindings(stdout: string): StaticFinding[] {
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

export function parseSwiftLintFindings(stdout: string): StaticFinding[] {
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

const TOOL_REPORT_SCHEMAS: Record<string, z.ZodTypeAny> = {
  biome: BiomeReportSchema,
  oxlint: OxlintReportSchema,
  fallow: FallowDeadCodeSchema,
  "fallow-dupes": FallowDupesSchema,
  ruff: RuffReportSchema,
  swiftlint: SwiftLintReportSchema,
};

/** Validate raw parsed JSON against the expected tool's Zod schema so schema drift marks the tool failed. */
export function validateToolJsonSchema(
  tool: string,
  rawJson: unknown,
): { ok: true } | { ok: false; error: string } {
  const schema = TOOL_REPORT_SCHEMAS[tool];
  if (!schema) return { ok: true };
  const res = schema.safeParse(rawJson);
  if (res.success) return { ok: true };
  const first = res.error.issues[0];
  return {
    ok: false,
    error: `schema mismatch: ${first?.path.join(".") || "root"} ${first?.message ?? "invalid"}`,
  };
}
