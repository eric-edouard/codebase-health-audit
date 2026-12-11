import { matchesAnyGlob } from "../core/batches";
import type { HealthMap, StaticDossier } from "../core/schemas";
import { WORKSPACE_AREA } from "./workspace-area";

const FALLOW_RULES = new Set(["boundary-violation", "unused-file", "unused-export", "unused-type"]);
const GATING_RULES = new Set(["gating-coverage", "gating-enforcement", "duplicate-type"]);

function staticToolForRule(rule: string): string | null {
  if (rule === "duplicate") return "fallow-dupes";
  if (GATING_RULES.has(rule) || rule.startsWith("gating")) return "gating";
  if (FALLOW_RULES.has(rule) || rule.startsWith("fallow")) return "fallow";
  if (rule.startsWith("biome")) return "biome";
  if (rule.startsWith("oxlint")) return "oxlint";
  if (rule.startsWith("swiftlint")) return "swiftlint";
  if (rule.startsWith("ruff")) return "ruff";
  return null;
}

/** Deterministically evaluate any clause tied to a staticRule against the static dossier. */
export function evaluateStaticClauses(
  map: HealthMap,
  staticDossier: StaticDossier,
): Record<string, Record<string, boolean>> {
  const scopeByArea = new Map(map.areas.map((a) => [a.key, a.scope]));
  const doneTools = new Set(staticDossier.tools.filter((t) => t.status === "done").map((t) => t.tool));
  const result: Record<string, Record<string, boolean>> = {};

  for (const criterion of map.criteria) {
    const checks = criterion.checks ?? [];
    const scope = scopeByArea.get(criterion.area) ?? [];
    const areaFindings =
      scope.length === 0 || criterion.area === WORKSPACE_AREA
        ? staticDossier.findings
        : staticDossier.findings.filter((f) => matchesAnyGlob(f.file, scope));

    const answers: Record<string, boolean> = {};
    for (const check of checks) {
      if (!check.staticRule) continue;
      const rule = check.staticRule;
      const expectedTool = staticToolForRule(rule);
      if (expectedTool && !doneTools.has(expectedTool)) continue;
      const hit = areaFindings.some((f) => f.rule === rule || f.tool === rule || f.rule.includes(rule));
      answers[check.id] = !hit;
    }
    if (Object.keys(answers).length > 0) result[criterion.id] = answers;
  }

  return result;
}
