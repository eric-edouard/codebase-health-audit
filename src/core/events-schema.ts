import { z } from "zod";
import { CoverageSchema } from "./coverage";
import { AngleSchema, GradeSchema, TierSchema } from "./schemas";
import { ModelsSummarySchema } from "./scoreboard-schema";
import { RunUsageSummarySchema, TokenUsageSchema } from "./usage";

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

const retryFields = {
  at: z.string().min(1),
  key: z.string().min(1),
  attempt: z.number().int().positive(),
  error: z.string(),
};

export const AuditEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("provider.state"),
    at: z.string().min(1),
    provider: z.string().min(1),
    active: z.number().int().nonnegative(),
    queued: z.number().int().nonnegative(),
    limit: z.number().int().nonnegative().nullable(),
    requested: z.number().int().positive().nullable(),
    reason: z.enum(["user", "memory", "load", "throttle", "timeout"]).nullable(),
    backoffUntil: z.number().nonnegative().nullable(),
  }),
  z.object({
    type: z.literal("measurement"),
    at: z.string().min(1),
    name: z.string().min(1),
    status: z.enum(["running", "done", "failed", "timeout"]),
    timeoutMs: z.number().positive(),
    durationMs: z.number().nonnegative().optional(),
    exitCode: z.number().int().nullable().optional(),
  }),
  z.object({
    type: z.literal("run.started"),
    at: z.string().min(1),
    runId: z.string().min(1),
    repo: z.string().min(1),
    sha: z.string().min(1),
    commitUrl: z.string().nullable(),
    areas: z.array(z.string().min(1)),
    models: ModelsSummarySchema.optional(),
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
    skippedClaims: z.array(z.string()).optional(),
    at: z.string().min(1),
    phase: z.enum([
      "mapping",
      "snapshot",
      "static",
      "graph",
      "measuring",
      "preparing",
      "scoring",
      "checking",
      "broad",
      "done",
    ]),
    detail: z.string(),
    activeSlots: z.array(z.enum(["a", "b"])).optional(),
    expectedScorerCalls: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal("static.tool.started"),
    at: z.string().min(1),
    tool: z.string().min(1),
    command: z.string().optional(),
  }),
  z.object({
    type: z.literal("static.tool.done"),
    at: z.string().min(1),
    tool: z.string().min(1),
    status: z.enum(["done", "skipped", "failed"]),
    durationMs: z.number().nonnegative(),
    findingCount: z.number().int().nonnegative(),
    sampleFindings: z.array(z.string()).optional(),
    reason: z.string().optional(),
  }),
  z.object({
    type: z.literal("graph.done"),
    at: z.string().min(1),
    fileCount: z.number().int().nonnegative(),
    edgeCount: z.number().int().nonnegative(),
    cycleCount: z.number().int().nonnegative(),
    twoWayPairCount: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("area.split"),
    at: z.string().min(1),
    area: z.string().min(1),
    totalTokens: z.number().int().nonnegative(),
    chunks: z.array(
      z.object({
        id: z.string().min(1),
        fileCount: z.number().int().nonnegative(),
        tokens: z.number().int().nonnegative(),
      }),
    ),
  }),
  z.object({
    type: z.literal("cell.state"),
    at: z.string().min(1),
    area: z.string().min(1),
    angle: AngleSchema,
    criterionId: z.string().min(1),
    state: CellStateValue,
    grade: GradeSchema.nullable().optional(),
    provisionalGrade: GradeSchema.nullable().optional(),
    votes: z
      .object({
        a: z.record(z.boolean().nullable()).optional(),
        b: z.record(z.boolean().nullable()).optional(),
      })
      .optional(),
    clauses: z
      .array(
        z.object({
          id: z.string().min(1),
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
    at: z.string().min(1),
    key: z.string().min(1),
    area: z.string().min(1).optional(),
    slot: z.enum(["a", "b"]).optional(),
    model: z.string().min(1),
    fileCount: z.number().int().nonnegative().optional(),
    tokens: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal("scorer.retry"),
    ...retryFields,
  }),
  z.object({
    type: z.literal("scorer.done"),
    at: z.string().min(1),
    key: z.string().min(1),
    area: z.string().optional(),
    slot: z.enum(["a", "b"]).optional(),
    ok: z.boolean(),
    durationMs: z.number().nonnegative(),
    reused: z.boolean().optional(),
    omitted: z.array(z.string()).optional(),
    dropped: z.array(z.object({ id: z.string(), issues: z.array(z.string()) })).optional(),
    gradeCount: z.number().int().nonnegative().optional(),
    usage: TokenUsageSchema.optional(),
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal("checker.started"),
    at: z.string().min(1),
    key: z.string().min(1),
    claimCount: z.number().int().nonnegative(),
    model: z.string().min(1),
  }),
  z.object({
    type: z.literal("checker.retry"),
    ...retryFields,
  }),
  z.object({
    type: z.literal("checker.done"),
    unresolved: z.array(z.object({ key: z.string(), reason: z.string() })).optional(),
    ok: z.boolean().optional(),
    error: z.string().optional(),
    at: z.string().min(1),
    key: z.string().min(1),
    confirmed: z.number().int().nonnegative(),
    refuted: z.number().int().nonnegative(),
    unruled: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative().optional(),
    usage: TokenUsageSchema.optional(),
  }),
  z.object({
    type: z.literal("broad.started"),
    at: z.string().min(1),
    model: z.string().min(1),
  }),
  z.object({
    type: z.literal("broad.done"),
    at: z.string().min(1),
    durationMs: z.number().nonnegative(),
    ok: z.boolean(),
    usage: TokenUsageSchema.optional(),
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal("run.done"),
    coverage: CoverageSchema.optional(),
    at: z.string().min(1),
    passing: z.number().int().nonnegative(),
    counted: z.number().int().nonnegative(),
    unruled: z.number().int().nonnegative(),
    fixPacketCount: z.number().int().nonnegative().optional(),
    durationMs: z.number().nonnegative().optional(),
    usage: RunUsageSummarySchema.optional(),
  }),
  z.object({
    type: z.literal("run.failed"),
    at: z.string().min(1),
    error: z.string(),
  }),
]);
export type AuditEvent = z.infer<typeof AuditEventSchema>;
