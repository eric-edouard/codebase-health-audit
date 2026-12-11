import { z } from "zod";
import { AngleSchema, GradeSchema, TierSchema } from "./schemas";

const CellStateValue = z.enum([
  "queued",
  "static-running",
  "static-pass",
  "static-fail",
  "scorer-a",
  "scorer-b",
  "cross-checking",
  "settled",
  "failed",
]);

export const AuditEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("run.started"),
    at: z.string(),
    runId: z.string(),
    repo: z.string(),
    sha: z.string(),
    commitUrl: z.string().nullable(),
    areas: z.array(z.string()),
    models: z
      .object({
        scorerA: z.string().nullable(),
        scorerB: z.string().nullable(),
        broad: z.string().nullable(),
      })
      .optional(),
    estimates: z
      .object({
        scorerByKey: z.record(z.string(), z.number().nonnegative()),
        broadMs: z.number().nonnegative().optional(),
        totalMs: z.number().nonnegative().optional(),
      })
      .optional(),
  }),
  z.object({
    type: z.literal("phase.changed"),
    at: z.string(),
    phase: z.enum(["mapping", "snapshot", "static", "graph", "scoring", "checking", "broad", "done"]),
    detail: z.string(),
  }),
  z.object({
    type: z.literal("static.tool.started"),
    at: z.string(),
    tool: z.string(),
    command: z.string().optional(),
  }),
  z.object({
    type: z.literal("static.tool.done"),
    at: z.string(),
    tool: z.string(),
    status: z.enum(["done", "skipped", "failed"]),
    durationMs: z.number(),
    findingCount: z.number().int(),
    sampleFindings: z.array(z.string()).optional(),
    reason: z.string().optional(),
  }),
  z.object({
    type: z.literal("graph.done"),
    at: z.string(),
    fileCount: z.number().int(),
    edgeCount: z.number().int(),
    cycleCount: z.number().int(),
    twoWayPairCount: z.number().int(),
  }),
  z.object({
    type: z.literal("area.split"),
    at: z.string(),
    area: z.string(),
    totalTokens: z.number().int(),
    chunks: z.array(z.object({ id: z.string(), fileCount: z.number().int(), tokens: z.number().int() })),
  }),
  z.object({
    type: z.literal("cell.state"),
    at: z.string(),
    area: z.string(),
    angle: AngleSchema,
    criterionId: z.string(),
    state: CellStateValue,
    grade: GradeSchema.nullable().optional(),
    provisionalGrade: GradeSchema.nullable().optional(),
    clauses: z
      .array(
        z.object({
          id: z.string(),
          tier: TierSchema,
          status: z.enum(["pending", "pass", "fail", "running", "disputed"]),
        }),
      )
      .optional(),
    model: z.string().optional(),
    detail: z.string().optional(),
  }),
  z.object({
    type: z.literal("scorer.started"),
    at: z.string(),
    key: z.string(),
    area: z.string().optional(),
    slot: z.enum(["a", "b"]).optional(),
    model: z.string(),
    fileCount: z.number().int().optional(),
    tokens: z.number().int().optional(),
  }),
  z.object({
    type: z.literal("scorer.retry"),
    at: z.string(),
    key: z.string(),
    attempt: z.number().int(),
    error: z.string(),
  }),
  z.object({
    type: z.literal("scorer.done"),
    at: z.string(),
    key: z.string(),
    area: z.string().optional(),
    slot: z.enum(["a", "b"]).optional(),
    ok: z.boolean(),
    durationMs: z.number(),
    gradeCount: z.number().int().optional(),
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal("checker.started"),
    at: z.string(),
    key: z.string(),
    claimCount: z.number().int(),
    model: z.string(),
  }),
  z.object({
    type: z.literal("checker.done"),
    at: z.string(),
    key: z.string(),
    confirmed: z.number().int(),
    refuted: z.number().int(),
    unruled: z.number().int(),
    durationMs: z.number().optional(),
  }),
  z.object({
    type: z.literal("broad.started"),
    at: z.string(),
    model: z.string(),
  }),
  z.object({
    type: z.literal("broad.done"),
    at: z.string(),
    durationMs: z.number(),
    ok: z.boolean(),
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal("run.done"),
    at: z.string(),
    passing: z.number().int(),
    counted: z.number().int(),
    unruled: z.number().int(),
    fixPacketCount: z.number().int().optional(),
    durationMs: z.number().optional(),
  }),
  z.object({
    type: z.literal("run.failed"),
    at: z.string(),
    error: z.string(),
  }),
]);
export type AuditEvent = z.infer<typeof AuditEventSchema>;
