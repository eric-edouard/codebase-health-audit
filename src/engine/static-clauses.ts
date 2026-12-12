import { matchesAnyGlob } from "../core/batches";
import { GRADES, type Grade } from "../core/grades";
import type { MeasuredOutcome } from "../core/merge";
import type { HealthMap, StaticDossier } from "../core/schemas";
import { runCommand, runPool } from "../static/exec";
import type { EventLog } from "./events";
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
): Record<string, Record<string, boolean | null>> {
  const scopeByArea = new Map(map.areas.map((a) => [a.key, a.scope]));
  const doneTools = new Set(staticDossier.tools.filter((t) => t.status === "done").map((t) => t.tool));
  const result: Record<string, Record<string, boolean | null>> = {};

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
      if (!expectedTool || !doneTools.has(expectedTool)) continue;
      const hit = areaFindings.some(
        (f) =>
          (!criterion.scope || matchesAnyGlob(f.file, criterion.scope)) &&
          (f.rule === rule || f.tool === rule),
      );
      answers[check.id] = !hit;
    }
    if (Object.keys(answers).length > 0) result[criterion.id] = answers;
  }

  return result;
}

function gradeFromMeasuredMax(value: number, max: Partial<Record<Grade, number>>): Grade {
  for (const grade of GRADES) {
    const cap = max[grade];
    if (cap !== undefined && value <= cap) return grade;
  }
  return "E";
}

/** Only repository-authored gates execute. Identical commands share one snapshot result. */
export async function evaluateMeasuredCriteria(
  map: HealthMap,
  srcDir: string,
  answers: Record<string, Record<string, boolean | null>> = {},
  events?: EventLog,
): Promise<Record<string, MeasuredOutcome>> {
  const commands = measurementCommands(map, answers);
  if (!commands.size) return {};
  events?.emit({
    type: "phase.changed",
    at: new Date().toISOString(),
    phase: "measuring",
    detail: `${commands.size} measurements`,
  });
  const run = async (command: string, timeoutMs: number, name: string) => {
    const base = { type: "measurement" as const, name, timeoutMs };
    events?.emit({ ...base, at: new Date().toISOString(), status: "running" });
    const result = await runCommand(["sh", "-c", command], { cwd: srcDir, timeoutMs });
    const { exitCode, durationMs, timedOut } = result;
    events?.emit({
      ...base,
      at: new Date().toISOString(),
      status: timedOut ? "timeout" : exitCode === 0 ? "done" : "failed",
      exitCode,
      durationMs,
    });
    return result;
  };
  if (map.setup) {
    const setup = await run(map.setup, 120000, "Setup");
    if (setup.timedOut || setup.exitCode !== 0) return {};
  }
  const results = new Map(
    await runPool(
      [...commands],
      4,
      async ([cmd, { ms, name }], i) => [cmd, await run(cmd, ms, `${i + 1}. ${name}`)] as const,
    ),
  );
  const outcomes: Record<string, MeasuredOutcome> = {};
  for (const c of map.criteria) {
    applyGates(c, results, answers[c.id]);
    const m = c.measured;
    if (!m || c.checks) continue;
    const r = results.get(m.command);
    if (r?.exitCode !== 0 || r.timedOut) continue;
    const last = r.stdout.trim().split("\n").at(-1);
    if (last && Number.isFinite(Number(last))) {
      const value = Number(last);
      outcomes[c.id] = { grade: gradeFromMeasuredMax(value, m.max), measured: { value, ...m } };
    }
  }
  return outcomes;
}

type Answers = Record<string, boolean | null>;
function measurementCommands(map: HealthMap, answers: Record<string, Answers>) {
  const commands = new Map<string, { ms: number; name: string }>();
  const add = (command: string, ms: number, id: string) => {
    const previous = commands.get(command);
    const name = /^[a-zA-Z0-9_.:-]{1,100}$/.test(id) ? id : "Measurement";
    commands.set(command, { ms: Math.max(ms, previous?.ms ?? 0), name: previous?.name ?? name });
  };
  for (const c of map.criteria) {
    if (c.measured && !c.checks) add(c.measured.command, 30000, c.id);
    for (const ch of c.checks ?? [])
      if (ch.measured) {
        const { command, slow } = ch.measured;
        add(command, slow ? 600000 : 10000, `${c.id}:${ch.id}`);
        const row = answers[c.id] ?? {};
        row[ch.id] = null;
        answers[c.id] = row;
      }
  }
  return commands;
}
function applyGates(
  c: HealthMap["criteria"][number],
  results: Map<string, Awaited<ReturnType<typeof runCommand>>>,
  row?: Answers,
) {
  for (const check of c.checks ?? []) {
    if (!check.measured) continue;
    const r = results.get(check.measured.command);
    if (!r || r.timedOut) continue;
    const violation = /^.+?:\d+:\s*\S/m.test(`${r.stdout}\n${r.stderr}`);

    if (row) row[check.id] = r.exitCode === 0 ? true : r.exitCode === 1 && violation ? false : null;
  }
}
