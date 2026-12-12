import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GeneratedMapSchema, type HealthMap } from "../core/schemas";
import type { SelectedModel } from "../discovery/tiers";
import { invokeLlmJson } from "../llm/adapters";
import type { EventLog } from "./events";

/**
 * Phase 0 auto-mapping: when a repository has no docs/health/map.json,
 * ask the top-tier model to partition tracked files into areas and generate
 * a Zod-validated HealthMap covering shared angles.
 */
export async function generateAutoMap(opts: {
  slug: string;
  trackedFiles: readonly string[];
  model: SelectedModel;
  runDir: string;
  events: EventLog;
}): Promise<HealthMap | undefined> {
  opts.events.emit({
    type: "phase.changed",
    at: new Date().toISOString(),
    phase: "mapping",
    detail: `No docs/health/map.json found — auto-mapping ${opts.trackedFiles.length} files with ${opts.model.model.id}`,
  });

  const prompt = [
    `Generate a codebase health map (strict JSON matching HealthMap) for repository "${opts.slug}".`,
    "Partition the tracked files into 2-6 logical areas with glob scopes and accurate `kinds` (e.g. library, pipeline, server, frontend, mobile, data, cli, infra).",
    "For every area, generate criteria across the 8 shared angles (structure, modularity, reuse, scale, gating, security, reliability, simplicity), with questions and 4 ladder checks (D, C, B, A) tailored to that area's `kinds` and actual responsibilities.",
    "Every check-based criterion MUST include at least one `A` check (the exemplary, zero-debt bar: zero duplicated types/rules, zero dead fallbacks or hardcoded stale lists, full edge-case test coverage) and one `B` check (solid production baseline).",
    "Also add 1-2 kind-specific angles ONLY for areas whose `kinds` warrant them (e.g. `ux-a11y` for frontend/mobile, `api-contracts` for server, `data-integrity` for data) — leave non-applicable areas without those cells.",
    "Give every check a mode: all for universal constraints, any for existential witnesses, global for cross-file reasoning. Never generate commands.",
    "Return ONLY valid JSON: { repo, exclude, hubs, areas: [{ key, kinds, scope, owns }], criteria: [{ id, area, angle, question, labels: { A, B, C, D, E }, checks: [{ id, grade, ask, mode }] }] }",
    "",
    "Tracked source files (sample up to 300):",
    opts.trackedFiles.slice(0, 300).join("\n"),
  ].join("\n");

  const res = await invokeLlmJson({
    selected: opts.model,
    prompt,
    schema: GeneratedMapSchema,
    timeoutMs: 180_000,
  });

  if (!res.ok) throw new Error(`Map generation failed: ${res.error}`);
  await writeFile(join(opts.runDir, "map.json"), JSON.stringify(res.data, null, 2));
  return res.data;
}
