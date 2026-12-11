import { z } from "zod";

export const GRADES = ["A", "B", "C", "D", "E"] as const;
export const TIERS = ["D", "C", "B", "A"] as const;
const SHARED_ANGLES = [
  "structure",
  "modularity",
  "reuse",
  "scale",
  "gating",
  "security",
  "reliability",
] as const;
const KINDS = ["server", "frontend", "pipeline", "agent", "library", "infra", "scripts", "native"] as const;
const ANGLES = [...SHARED_ANGLES, ...KINDS, "simplicity"] as const;

const GradeSchema = z.enum(GRADES);
const TierSchema = z.enum(TIERS);
const AngleSchema = z.enum(ANGLES);
const KindSchema = z.enum(KINDS);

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

const CriterionSchema = z.object({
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
});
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

const StaticDossierSchema = z.object({
  generatedAt: z.string(),
  languages: z.array(z.string()),
  tools: z.array(StaticToolRunSchema),
  findings: z.array(StaticFindingSchema),
});
export type StaticDossier = z.infer<typeof StaticDossierSchema>;

const RawRowSchema = z.object({
  file: z.string().min(1),
  verdict: z.enum(["fine", "problem"]),
  clause: z.string().optional(),
  hit: z.string().optional(),
  text: z.string().optional(),
});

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

const RawScoreSchema = z.object({
  area: z.string().min(1),
  grades: z.array(RawGradeSchema),
  defects: z.array(DefectSchema).default([]),
  wheels: z
    .array(z.object({ what: z.string(), category: z.string(), paths: z.array(z.string()) }))
    .default([]),
  conventions: z
    .array(z.object({ topic: z.string(), rule: z.string(), examples: z.string().default("") }))
    .default([]),
});
export type RawScore = z.infer<typeof RawScoreSchema>;

export const AuditEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("run.started"),
    at: z.string(),
    runId: z.string(),
    repo: z.string(),
    sha: z.string(),
    commitUrl: z.string().nullable(),
    areas: z.array(z.string()),
  }),
  z.object({ type: z.literal("static.tool.started"), at: z.string(), tool: z.string() }),
  z.object({
    type: z.literal("static.tool.done"),
    at: z.string(),
    tool: z.string(),
    status: z.enum(["done", "skipped", "failed"]),
    durationMs: z.number(),
    findingCount: z.number().int(),
    reason: z.string().optional(),
  }),
  z.object({
    type: z.literal("area.split"),
    at: z.string(),
    area: z.string(),
    totalTokens: z.number().int(),
    chunks: z.array(z.object({ id: z.string(), fileCount: z.number().int(), tokens: z.number().int() })),
  }),
  z.object({ type: z.literal("scorer.started"), at: z.string(), key: z.string(), model: z.string() }),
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
    ok: z.boolean(),
    durationMs: z.number(),
    error: z.string().optional(),
  }),
  z.object({
    type: z.literal("checker.done"),
    at: z.string(),
    key: z.string(),
    confirmed: z.number().int(),
    refuted: z.number().int(),
    unruled: z.number().int(),
  }),
  z.object({
    type: z.literal("run.done"),
    at: z.string(),
    passing: z.number().int(),
    counted: z.number().int(),
    unruled: z.number().int(),
  }),
]);
export type AuditEvent = z.infer<typeof AuditEventSchema>;

const FixPacketSchema = z.object({
  id: z.string(),
  area: z.string(),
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
