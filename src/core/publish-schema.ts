import { z } from "zod";

export const PublishConfigSchema = z.object({
  mode: z.enum(["off", "branch"]).default("off"),
  dir: z
    .string()
    .default("docs/health")
    .transform((d) => d.replace(/^\/+|\/+$/g, ""))
    .pipe(z.string().min(1)),
  branch: z.string().min(1).default("health-reports"),
  push: z.boolean().default(false),
  badges: z.boolean().default(true),
});

export type PublishConfig = z.infer<typeof PublishConfigSchema>;
