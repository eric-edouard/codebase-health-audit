import { z } from "zod";
import { CoverageSchema } from "./coverage";
import { LineageSchema } from "./lineage-schema";
import { AngleSchema, DefectSchema, GradeSchema, QuoteSchema, TierSchema } from "./schemas";
import { RunUsageSummarySchema } from "./usage";

export const ModelsSummarySchema = z.object({
  scorerA: z.string().nullable(),
  scorerB: z.string().nullable(),
  broad: z.string().nullable(),
});

const AreaScoreSchema = z.object({
  passing: z.number().int().nonnegative(),
  counted: z.number().int().nonnegative(),
  worst: GradeSchema.nullable(),
});

const SlotResultSchema = z.object({
  grade: GradeSchema.nullable(),
  answers: z.record(z.string(), z.boolean().nullable()),
  quotesByClause: z.record(z.string(), z.array(QuoteSchema)),
  why: z.string(),
  fix: z.string(),
});
export type SlotResult = z.infer<typeof SlotResultSchema>;

const MeasuredResultSchema = z.object({
  value: z.number(),
  verify: z.string().optional(),
  command: z.string().min(1),
  max: z.record(GradeSchema, z.number()),
});
export type MeasuredResult = z.infer<typeof MeasuredResultSchema>;

const ResolvedClauseSchema = z.object({
  id: z.string().min(1),
  tier: TierSchema,
  ask: z.string().min(1),
  firstSeenRunId: z.string().min(1),
});

const MergedCriterionSchema = z.object({
  id: z.string().min(1),
  area: z.string().min(1),
  angle: AngleSchema,
  question: z.string().min(1),
  hash: z.string().min(1),
  inputHash: z.string().optional(),
  stale: z.boolean().optional(),
  counted: z.boolean(),
  grade: GradeSchema.nullable(),
  previous: GradeSchema.nullable(),
  trend: z.enum(["new", "same", "better", "worse", "carried"]),
  disputed: z.boolean(),
  single: z.boolean(),
  threshold: z.enum(["met", "below", "single", "uncertain"]).optional(),
  gaps: z.record(z.string(), z.string()).optional(),
  checks: z.record(z.string(), z.boolean().nullable()),
  clauseLineage: z.record(z.string(), LineageSchema).optional(),
  resolvedClauses: z.array(ResolvedClauseSchema).optional(),
  measured: MeasuredResultSchema.optional(),
  failingClauses: z.array(z.object({ id: z.string().min(1), tier: TierSchema, ask: z.string().min(1) })),
  quotesByClause: z.record(z.string(), z.array(QuoteSchema)),
  defects: z.array(
    DefectSchema.extend({
      slot: z.enum(["a", "b"]),
      confirmed: z.boolean(),
      lineage: LineageSchema.optional(),
    }),
  ),
  a: SlotResultSchema.nullable(),
  b: SlotResultSchema.nullable(),
});
export type MergedCriterion = z.infer<typeof MergedCriterionSchema>;

const FixPacketSchema = z.object({
  id: z.string().min(1),
  area: z.string().min(1),
  worst: GradeSchema,
  criteria: z.array(z.string().min(1)),
  failingClauses: z.array(
    z.object({
      criterion: z.string().min(1),
      clause: z.string().min(1),
      tier: TierSchema,
      ask: z.string().min(1),
    }),
  ),
  quotes: z.array(QuoteSchema.extend({ criterion: z.string().min(1), clause: z.string().min(1) })),
  files: z.array(z.string().min(1)),
  callers: z.array(z.string().min(1)),
  verificationCommands: z.array(z.string().min(1)),
  projectedLift: z.number().int().nonnegative(),
});
export type FixPacket = z.infer<typeof FixPacketSchema>;

export const StoredScoreboardSchema = z.object({
  reused: z.number().int().nonnegative().optional(),
  runId: z.string().min(1).optional(),
  repo: z.string().min(1).optional(),
  sha: z.string().min(1),
  commitUrl: z.string().nullable(),
  at: z.string().min(1).optional(),
  models: ModelsSummarySchema.optional(),
  coverage: CoverageSchema.optional(),
  usage: RunUsageSummarySchema.optional(),
  areas: z.record(z.string(), AreaScoreSchema),
  criteria: z.array(MergedCriterionSchema),
  fixPackets: z.array(FixPacketSchema),
});
export type StoredScoreboard = z.infer<typeof StoredScoreboardSchema>;

export const GraphSummarySchema = z.object({
  cycles: z.array(z.array(z.string().min(1))),
  twoWayAreaPairs: z.array(
    z.object({
      a: z.string().min(1),
      b: z.string().min(1),
      aToB: z.number().int().nonnegative(),
      bToA: z.number().int().nonnegative(),
    }),
  ),
  callersByFile: z.record(z.string(), z.array(z.string().min(1))).optional(),
});
export type GraphSummary = z.infer<typeof GraphSummarySchema>;

const ScopeSummarySchema = z.object({
  areas: z.array(z.string().min(1)),
  angles: z.array(z.string().min(1)),
});

const RunListEntrySchema = z.object({
  runId: z.string().min(1),
  repo: z.string().min(1),
  at: z.string().min(1),
  sha: z.string().min(1),
  commitUrl: z.string().nullable(),
  models: ModelsSummarySchema.optional(),
  coverage: CoverageSchema.optional(),
  usage: RunUsageSummarySchema.optional(),
  passing: z.number().int().nonnegative(),
  counted: z.number().int().nonnegative(),
  fixPacketCount: z.number().int().nonnegative(),
  areas: z.record(z.string(), AreaScoreSchema),
  scoredScope: ScopeSummarySchema.optional(),
  nonAScope: ScopeSummarySchema.optional(),
});
export type RunListEntry = z.infer<typeof RunListEntrySchema>;

const GradeDeltaSchema = z.object({
  id: z.string().min(1),
  area: z.string().min(1),
  angle: AngleSchema,
  from: GradeSchema.nullable(),
  to: GradeSchema.nullable(),
});

const RunComparisonSchema = z.object({
  baseRunId: z.string().min(1),
  headRunId: z.string().min(1),
  baseSha: z.string().min(1),
  headSha: z.string().min(1),
  baseCommitUrl: z.string().nullable().optional(),
  headCommitUrl: z.string().nullable().optional(),
  comparable: z.number().optional(),
  passingDelta: z.number().int(),
  improved: z.array(GradeDeltaSchema),
  regressed: z.array(GradeDeltaSchema),
  unchanged: z.number().int().nonnegative(),
});
export type RunComparison = z.infer<typeof RunComparisonSchema>;
