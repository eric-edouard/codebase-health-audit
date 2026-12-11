import { z } from "zod";

export const GRADES = ["A", "B", "C", "D", "E"] as const;
export const TIERS = ["D", "C", "B", "A"] as const;

export const GradeSchema = z.enum(GRADES);
export const TierSchema = z.enum(TIERS);
const SlugSchema = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "Must be a lowercase slug");
export const AngleSchema = SlugSchema;
const KindSchema = SlugSchema;

export type Grade = z.infer<typeof GradeSchema>;

const QuoteSchema = z.object({
  file: z.string().min(1),
  text: z.string().min(1),
  line: z.number().int().positive().optional(),
});
export type Quote = z.infer<typeof QuoteSchema>;

const ClauseCheckSchema = z.object({
  id: z.string().min(1),
  grade: TierSchema,
  ask: z.string().min(1),
  measured: z.object({ command: z.string().min(1), slow: z.boolean().optional() }).optional(),
  probe: z
    .object({ command: z.string().min(1) })
    .nullable()
    .optional(),
  staticRule: z.string().min(1).optional(),
});
export type ClauseCheck = z.infer<typeof ClauseCheckSchema>;

const CriterionSchema = z
  .object({
    id: z.string().min(1),
    area: z.string().min(1),
    angle: AngleSchema,
    question: z.string().min(1),
    labels: z.record(GradeSchema, z.string().min(1)),
    checks: z.array(ClauseCheckSchema).min(3).max(6).optional(),
    measured: z
      .object({
        command: z.string().min(1),
        max: z.record(GradeSchema, z.number().int()),
      })
      .optional(),
    from: z.array(z.string().min(1)).optional(),
  })
  .refine(
    (c) => !c.checks || (c.checks.some((ch) => ch.grade === "A") && c.checks.some((ch) => ch.grade === "B")),
    { message: "Every check-based criterion must define at least one A check and one B check" },
  );
export type Criterion = z.infer<typeof CriterionSchema>;

const AreaSchema = z.object({
  key: z.string().min(1),
  kinds: z.array(KindSchema).default([]),
  grows: z.boolean().optional(),
  scope: z.array(z.string().min(1)).default([]),
  owns: z.array(z.string().min(1)).optional(),
});

export const MapSchema = z.object({
  repo: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
  exclude: z.array(z.string()).default([]),
  hubs: z.array(z.string()).default([]),
  setup: z.string().min(1).optional(),
  inbox: z
    .array(z.object({ command: z.string().min(1), why: z.string().min(1), from: z.string().min(1) }))
    .default([]),
  areas: z.array(AreaSchema),
  criteria: z.array(CriterionSchema),
});
export type HealthMap = z.infer<typeof MapSchema>;

const StaticFindingSchema = z.object({
  tool: z.string().min(1),
  rule: z.string().min(1),
  angle: AngleSchema,
  file: z.string().min(1),
  line: z.number().int().positive(),
  severity: z.enum(["error", "warning", "info"]),
  message: z.string().min(1),
});
export type StaticFinding = z.infer<typeof StaticFindingSchema>;

const StaticToolRunSchema = z.object({
  tool: z.string().min(1),
  status: z.enum(["done", "skipped", "failed"]),
  durationMs: z.number().nonnegative(),
  findingCount: z.number().int().nonnegative(),
  reason: z.string().optional(),
});
export type StaticToolRun = z.infer<typeof StaticToolRunSchema>;

const PonytailMarkerSchema = z.object({
  file: z.string().min(1),
  line: z.number().int().positive(),
  note: z.string().min(1),
  hasTrigger: z.boolean(),
});
export type PonytailMarker = z.infer<typeof PonytailMarkerSchema>;

const StaticDossierSchema = z.object({
  generatedAt: z.string(),
  languages: z.array(z.string()),
  tools: z.array(StaticToolRunSchema),
  findings: z.array(StaticFindingSchema),
  markers: z.array(PonytailMarkerSchema).default([]),
});
export type StaticDossier = z.infer<typeof StaticDossierSchema>;

const RawRowSchema = z.discriminatedUnion("verdict", [
  z.object({
    file: z.string().min(1),
    verdict: z.literal("fine"),
    clause: z.string().optional(),
    text: z.string().optional(),
  }),
  z.object({
    file: z.string().min(1),
    verdict: z.literal("problem"),
    clause: z.string().min(1),
    text: z.string().min(1),
  }),
]);

const RawGradeSchema = z.object({
  id: z.string().min(1),
  checks: z.record(z.string(), z.boolean().nullable()),
  rows: z.array(RawRowSchema),
  why: z.string().min(1),
  fix: z.string().default(""),
});

const DefectSchema = z.object({
  criterion: z.string().min(1),
  harm: z.string().min(1),
  file: z.string().min(1),
  text: z.string().min(1),
});

const CutTagSchema = z.enum(["delete", "yagni", "shrink", "native", "stdlib", "library"]);

const CutCandidateSchema = z.object({
  tag: CutTagSchema,
  what: z.string().min(1),
  replacement: z.string().min(1),
  paths: z.array(z.string().min(1)).default([]),
  estimatedLines: z.number().int().nonnegative().default(0),
  estimatedDeps: z.number().int().default(0),
});
export type CutCandidate = z.infer<typeof CutCandidateSchema>;

export const RawScoreSchema = z.object({
  area: z.string().min(1),
  grades: z.array(RawGradeSchema),
  defects: z.array(DefectSchema).default([]),
  cuts: z.array(CutCandidateSchema).default([]),
  conventions: z
    .array(z.object({ topic: z.string(), rule: z.string(), examples: z.string().default("") }))
    .default([]),
});
export type RawScore = z.infer<typeof RawScoreSchema>;

export const CheckerRulingsSchema = z.object({
  rulings: z.record(z.string(), z.boolean()),
});

const OwnerDecisionCutSchema = CutCandidateSchema.extend({
  writtenDecision: z.string().min(1),
});

export const BroadReadSchema = z
  .object({
    headline: z.string().min(1),
    systemicRisks: z
      .array(
        z.object({
          title: z.string().min(1),
          severity: z.enum(["high", "medium", "low"]),
          areas: z.array(z.string()).default([]),
          summary: z.string().min(1),
        }),
      )
      .default([]),
    topPriorities: z
      .array(
        z.object({
          title: z.string().min(1),
          why: z.string().min(1),
          batchId: z.string().nullable().optional(),
        }),
      )
      .default([]),
    e2eGaps: z
      .array(
        z.object({
          flow: z.string().min(1),
          gap: z.string().min(1),
          areas: z.array(z.string()).default([]),
        }),
      )
      .default([]),
    cleanCuts: z.array(CutCandidateSchema).default([]),
    needsOwnerDecision: z.array(OwnerDecisionCutSchema).default([]),
    lookedAtAndKept: z.array(z.object({ subject: z.string().min(1), why: z.string().min(1) })).default([]),
    limits: z.string().default(""),
  })
  .transform((raw) => {
    const byLinesDesc = <T extends { estimatedLines: number; what: string }>(a: T, b: T) =>
      b.estimatedLines - a.estimatedLines || a.what.localeCompare(b.what);
    const cleanCuts = [...raw.cleanCuts].sort(byLinesDesc);
    const needsOwnerDecision = [...raw.needsOwnerDecision].sort(byLinesDesc);
    const cleanLines = cleanCuts.reduce((s, c) => s + c.estimatedLines, 0);
    const cleanDeps = cleanCuts.reduce((s, c) => s + c.estimatedDeps, 0);
    const decLines = needsOwnerDecision.reduce((s, c) => s + c.estimatedLines, 0);
    const decDeps = needsOwnerDecision.reduce((s, c) => s + c.estimatedDeps, 0);
    return {
      ...raw,
      cleanCuts,
      needsOwnerDecision,
      netSavings: {
        cleanLines,
        cleanDeps,
        withDecisionsLines: cleanLines + decLines,
        withDecisionsDeps: cleanDeps + decDeps,
      },
    };
  });
export type BroadRead = z.infer<typeof BroadReadSchema>;

const SlotResultSchema = z.object({
  grade: GradeSchema.nullable(),
  answers: z.record(z.string(), z.boolean().nullable()),
  quotesByClause: z.record(z.string(), z.array(QuoteSchema)),
  why: z.string(),
  fix: z.string(),
});
export type SlotResult = z.infer<typeof SlotResultSchema>;

const MergedCriterionSchema = z.object({
  id: z.string().min(1),
  area: z.string().min(1),
  angle: AngleSchema,
  question: z.string().min(1),
  hash: z.string().min(1),
  counted: z.boolean(),
  grade: GradeSchema.nullable(),
  previous: GradeSchema.nullable(),
  trend: z.enum(["new", "same", "better", "worse", "carried"]),
  disputed: z.boolean(),
  single: z.boolean(),
  checks: z.record(z.string(), z.boolean().nullable()),
  failingClauses: z.array(z.object({ id: z.string(), tier: TierSchema, ask: z.string() })),
  quotesByClause: z.record(z.string(), z.array(QuoteSchema)),
  defects: z.array(DefectSchema.extend({ slot: z.enum(["a", "b"]), confirmed: z.boolean() })),
  a: SlotResultSchema.nullable(),
  b: SlotResultSchema.nullable(),
});
export type MergedCriterion = z.infer<typeof MergedCriterionSchema>;

const FixPacketSchema = z.object({
  id: z.string().min(1),
  area: z.string().min(1),
  worst: GradeSchema,
  criteria: z.array(z.string()),
  failingClauses: z.array(
    z.object({ criterion: z.string(), clause: z.string(), tier: TierSchema, ask: z.string() }),
  ),
  quotes: z.array(QuoteSchema.extend({ criterion: z.string(), clause: z.string() })),
  files: z.array(z.string()),
  callers: z.array(z.string()),
  verificationCommands: z.array(z.string()),
  projectedLift: z.number().int().nonnegative(),
});
export type FixPacket = z.infer<typeof FixPacketSchema>;
