import { z } from "zod";
import { LineageSchema } from "./lineage-schema";

const CutTagSchema = z.enum(["delete", "yagni", "shrink", "native", "stdlib", "library"]);

export const CutCandidateSchema = z.object({
  tag: CutTagSchema,
  what: z.string().min(1).max(500),
  replacement: z.string().min(1).max(500),
  paths: z.array(z.string().min(1).max(500)).max(200).default([]),
  estimatedLines: z.number().int().nonnegative().max(1_000_000).default(0),
  estimatedDeps: z.number().int().min(-100).max(100).default(0),
  lineage: LineageSchema.optional(),
});
export type CutCandidate = z.infer<typeof CutCandidateSchema>;

const OwnerDecisionCutSchema = CutCandidateSchema.extend({
  writtenDecision: z.string().min(1),
});

export const BroadReadSchema = z
  .object({
    headline: z.string().min(1),
    systemicRisks: z
      .array(
        z.object({
          id: z.string().min(1).optional(),
          title: z.string().min(1),
          severity: z.enum(["high", "medium", "low"]),
          areas: z.array(z.string()).default([]),
          summary: z.string().min(1),
          lineage: LineageSchema.optional(),
        }),
      )
      .default([]),
    resolvedRisks: z
      .array(
        z.object({
          id: z.string().min(1),
          title: z.string().min(1),
          severity: z.enum(["high", "medium", "low"]).default("medium"),
          areas: z.array(z.string()).default([]),
          firstSeenRunId: z.string().min(1).optional(),
          resolutionNote: z.string().min(1),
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
    const byLinesDesc = <
      T extends {
        tag: string;
        estimatedLines: number;
        what: string;
        paths: string[];
        replacement: string;
        estimatedDeps: number;
        writtenDecision?: string;
      },
    >(
      a: T,
      b: T,
    ) =>
      b.estimatedLines - a.estimatedLines ||
      a.what.localeCompare(b.what) ||
      a.tag.localeCompare(b.tag) ||
      a.paths.join(",").localeCompare(b.paths.join(",")) ||
      a.replacement.localeCompare(b.replacement) ||
      a.estimatedDeps - b.estimatedDeps ||
      (a.writtenDecision ?? "").localeCompare(b.writtenDecision ?? "");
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
