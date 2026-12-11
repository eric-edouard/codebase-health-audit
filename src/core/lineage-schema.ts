import { z } from "zod";

/** Compounding lineage metadata: `New` vs `Since <run>` is derived by comparing `firstSeenRunId === currentRunId`. */
export const LineageSchema = z.object({
  firstSeenRunId: z.string().min(1),
  unconfirmedCount: z.number().int().nonnegative().optional(),
});
export type Lineage = z.infer<typeof LineageSchema>;
