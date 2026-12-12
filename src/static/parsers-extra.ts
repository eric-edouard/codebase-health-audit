import { z } from "zod";
import type { StaticFinding } from "../core/schemas";
import { BiomeReportSchema, FallowDeadCodeSchema, OxlintReportSchema, parseJsonSafe } from "./parsers";

const FallowDupesSchema = z.object({
  clone_groups: z.array(
    z.object({
      instances: z.array(z.object({ file: z.string().min(1), start_line: z.number().optional() })).min(2),
    }),
  ),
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
  biome: BiomeReportSchema.extend({ diagnostics: BiomeReportSchema.shape.diagnostics.removeDefault() }),
  oxlint: OxlintReportSchema.extend({ diagnostics: OxlintReportSchema.shape.diagnostics.removeDefault() }),
  fallow: FallowDeadCodeSchema.required().extend({
    unused_files: FallowDeadCodeSchema.shape.unused_files.removeDefault(),
    unused_exports: FallowDeadCodeSchema.shape.unused_exports.removeDefault(),
    unused_types: FallowDeadCodeSchema.shape.unused_types.removeDefault(),
    boundary_violations: FallowDeadCodeSchema.shape.boundary_violations.removeDefault(),
  }),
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
  if (res.success) {
    if (
      tool === "fallow-dupes" &&
      Number((rawJson as { clone_groups_omitted?: number }).clone_groups_omitted) > 0
    )
      return { ok: false, error: "Incomplete duplicate report" };
    return { ok: true };
  }
  const first = res.error.issues[0];
  return {
    ok: false,
    error: `schema mismatch: ${first?.path.join(".") || "root"} ${first?.message ?? "invalid"}`,
  };
}

// Call only after report validation. Fallow also counts categories outside our four rules.
export function validToolExit(tool: string, code: number | null, findings: number) {
  if (code === 0) return true;
  if (tool === "swiftlint") return code === 2 && findings > 0;
  return code === 1 && (tool === "fallow" || findings > 0);
}
