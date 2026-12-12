import { z } from "zod";
import { CutCandidateSchema } from "./broad-schema";
import { GRADES } from "./grades";

export const TIERS = ["D", "C", "B", "A"] as const;
export const DEFAULT_MAX_CHUNK_TOKENS = 200_000;

export const GradeSchema = z.enum(GRADES);
export const TierSchema = z.enum(TIERS);
const SlugSchema = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "Must be a lowercase slug");
export const AngleSchema = SlugSchema;
const KindSchema = SlugSchema;

export const QuoteSchema = z.object({
  file: z.string().min(1).max(500),
  text: z.string().min(1).max(2_000),
  line: z.number().int().positive().optional(),
});
export type Quote = z.infer<typeof QuoteSchema>;

const SafeClauseKeySchema = z
  .string()
  .min(1)
  .refine((k) => k !== "__proto__" && k !== "constructor" && k !== "prototype", {
    message: "Invalid clause identifier",
  });

const ModeSchema = z.enum(["all", "any", "global"]);
export type CheckMode = z.infer<typeof ModeSchema>;
export function implicitModeCount(checks: readonly { mode?: CheckMode }[] = []) {
  return checks.filter((ch) => !ch.mode).length;
}
export function checkMode(ch: { mode?: CheckMode }): CheckMode {
  return ch.mode ?? "all";
}

const CommandSchema = z.object({ command: z.string().trim().min(1), slow: z.boolean().optional() }).strict();
const ClauseCheckSchema = z
  .object({
    id: SafeClauseKeySchema,
    grade: TierSchema,
    ask: z.string().min(1),
    mode: ModeSchema.optional(),
    inventory: z
      .object({
        directories: z.array(z.string().regex(/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/)).min(1),
        minimum: z.number().int().positive(),
      })
      .strict()
      .optional(),
    sources: z.array(z.string().trim().min(1)).min(1).optional(),
    measured: CommandSchema.optional(),
    probe: z
      .union([CommandSchema, z.object({ commands: z.array(CommandSchema).min(1).max(16) }).strict()])
      .nullable()
      .optional(),
    staticRule: z.string().min(1).optional(),
  })
  .strict()
  .refine(
    (ch) => !ch.sources || (ch.mode === "global" && !ch.measured && !ch.staticRule && !ch.inventory),
    "Source bundles require a global judgment",
  )
  .refine(
    (ch) =>
      !ch.inventory ||
      (!ch.measured && !ch.staticRule && ch.inventory.minimum <= new Set(ch.inventory.directories).size),
    "Inventory needs distinct directory candidates and no other rule",
  );
export type ProbeEvidence = Record<string, { status: string; locations: string[] }>;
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
        verify: z.string().trim().min(1).optional(),
        max: z.record(GradeSchema, z.number().int()),
      })
      .optional(),
    scope: z.array(z.string().min(1)).nonempty().optional(),
    reviewSources: z
      .object({
        include: z.array(z.string().trim().min(1)).min(1),
        exclude: z.array(z.string().trim().min(1)).optional(),
      })
      .strict()
      .optional(),
  })
  .refine(
    (c) =>
      !c.reviewSources ||
      (!c.scope && !c.measured && c.checks?.every((ch) => !ch.staticRule && !ch.inventory && !ch.measured)),
    {
      message: "Explicit review sources replace area evidence for scored criteria only",
    },
  )
  .refine((c) => Boolean(c.checks || c.measured), {
    message: "Every criterion must define checks or measured evaluation",
  })
  .refine(
    (c) => !c.checks || (c.checks.some((ch) => ch.grade === "A") && c.checks.some((ch) => ch.grade === "B")),
    { message: "Every check-based criterion must define at least one A check and one B check" },
  )
  .refine((c) => !c.checks || new Set(c.checks.map((ch) => ch.id)).size === c.checks.length, {
    message: "Clause check ids must be unique within a criterion",
  });
export type Criterion = z.infer<typeof CriterionSchema>;

const AreaSchema = z
  .object({
    key: z.string().min(1),
    kinds: z.array(KindSchema).default([]),
    grows: z.boolean().optional(),
    scope: z.array(z.string().min(1)).default([]),
    owns: z.array(z.string().min(1)).optional(),
  })
  .strict();

export const MapSchema = z
  .object({
    repo: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
    exclude: z.array(z.string().min(1)).default([]),
    hubs: z.array(z.string().min(1)).default([]),
    linkedTests: z.boolean().optional(),
    deferred: z.array(z.string().min(1)).optional(),
    setup: z.string().min(1).optional(),
    inbox: z
      .array(z.object({ command: z.string().min(1), why: z.string().min(1), from: z.string().min(1) }))
      .default([]),
    areas: z.array(AreaSchema),
    criteria: z.array(CriterionSchema),
  })
  .strict()
  .refine((m) => new Set(m.areas.map((a) => a.key)).size === m.areas.length, {
    message: "Area keys must be unique",
  })
  .refine((m) => new Set(m.criteria.map((c) => c.id)).size === m.criteria.length, {
    message: "Criterion ids must be unique",
  })
  .refine(
    (m) => {
      const areaKeys = new Set(m.areas.map((a) => a.key));
      return m.criteria.every((c) => areaKeys.has(c.area));
    },
    { message: "Every criterion area must reference a declared area key" },
  );
export const GeneratedMapSchema = MapSchema.refine(
  (m) =>
    m.linkedTests === undefined &&
    !m.deferred &&
    !m.setup &&
    !m.inbox.length &&
    m.criteria.every(
      (c) =>
        !c.measured &&
        !c.reviewSources &&
        c.checks?.every((ch) => ch.mode && !ch.probe && !ch.measured && !ch.sources && !ch.inventory),
    ),
  "Generated checks require explicit modes and cannot supply commands",
);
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

export const StaticDossierSchema = z.object({
  generatedAt: z.string().min(1),
  languages: z.array(z.string().min(1)),
  tools: z.array(StaticToolRunSchema),
  findings: z.array(StaticFindingSchema),
  markers: z.array(PonytailMarkerSchema).default([]),
});
export type StaticDossier = z.infer<typeof StaticDossierSchema>;

const RawRowSchema = z.discriminatedUnion("verdict", [
  z.object({
    file: z.string().min(1).max(500),
    verdict: z.literal("fine"),
    clause: SafeClauseKeySchema.optional(),
    text: z.string().max(2_000).optional(),
  }),
  z.object({
    file: z.string().min(1).max(500),
    verdict: z.literal("problem"),
    clause: SafeClauseKeySchema,
    text: z.string().min(1).max(2_000),
  }),
]);

const RawGradeSchema = z.object({
  id: z.string().min(1),
  checks: z.record(SafeClauseKeySchema, z.boolean().nullable()),
  rows: z.array(RawRowSchema).max(500),
  why: z.string().min(1).max(4_000),
  fix: z.string().max(4_000).default(""),
});

export const DefectSchema = z.object({
  criterion: z.string().min(1),
  harm: z.string().min(1),
  file: z.string().min(1),
  text: z.string().min(1),
});

export function scoreSchema(onDrop?: (id: string, issues: string[]) => void) {
  const ResilientGradesSchema = z
    .array(z.unknown())
    .max(500)
    .transform((items) =>
      items.flatMap((item) => {
        const parsed = RawGradeSchema.safeParse(item);
        if (parsed.success) return [parsed.data];
        const id =
          item && typeof item === "object" && "id" in item && typeof item.id === "string"
            ? item.id
            : "unknown";
        onDrop?.(
          id,
          parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.join(".")} (${issue.code})`),
        );
        return [];
      }),
    )
    .refine((grades) => grades.length > 0, { message: "grades must contain at least one valid grade" });

  return z.object({
    area: z.string().min(1),
    grades: ResilientGradesSchema,
    defects: z.array(DefectSchema).default([]),
    cuts: z.array(CutCandidateSchema).default([]),
    conventions: z
      .array(
        z.object({ topic: z.string().min(1), rule: z.string().min(1), examples: z.string().default("") }),
      )
      .default([]),
  });
}
export const RawScoreSchema = scoreSchema();
export type RawScore = z.infer<typeof RawScoreSchema>;

export const CheckerRulingsSchema = z.object({
  proof: z.record(z.string(), QuoteSchema).optional(),
  reasons: z.record(z.string(), z.string()).optional(),
  rulings: z.record(z.string(), z.enum(["failure", "compliance", "insufficient"])),
});
