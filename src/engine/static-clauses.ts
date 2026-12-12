import { GRADES, type Grade } from "../core/grades";
import type { MeasuredOutcome } from "../core/merge";
import type { ClauseCheck, HealthMap, ProbeEvidence, StaticDossier } from "../core/schemas";
import { matchesAnyGlob } from "../core/scope";
import { runCommand, runPool } from "../static/exec";
import type { EventLog } from "./events";
import { WORKSPACE_AREA } from "./workspace-area";

const FALLOW_RULES = new Set(["boundary-violation", "unused-file", "unused-export", "unused-type"]);
const GATING_RULES = new Set(["gating-coverage", "gating-enforcement", "duplicate-type"]);

function staticToolForRule(rule: string): string | null {
  if (rule === "duplicate") return "fallow-dupes";
  if (GATING_RULES.has(rule)) return "gating";
  if (FALLOW_RULES.has(rule)) return "fallow";
  if (rule === "biome") return "biome";
  if (rule === "oxlint") return "oxlint";
  if (rule === "swiftlint") return "swiftlint";
  if (rule === "ruff") return "ruff";
  return null;
}

function directoryCount(rule: NonNullable<ClauseCheck["inventory"]>, tracked?: readonly string[]) {
  if (!tracked?.length) return null;
  const found = new Set(rule.directories.filter((dir) => tracked.some((f) => f.startsWith(`${dir}/`))));
  return found.size >= rule.minimum;
}

/** Deterministically evaluate any clause tied to a staticRule against the static dossier. */
export function evaluateStaticClauses(
  map: HealthMap,
  staticDossier: StaticDossier,
  tracked?: readonly string[],
): Record<string, Record<string, boolean | null>> {
  const scopeByArea = new Map(map.areas.map((a) => [a.key, a.scope]));
  const doneTools = new Set(staticDossier.tools.filter((t) => t.status === "done").map((t) => t.tool));
  const result: Record<string, Record<string, boolean | null>> = {};

  for (const criterion of map.criteria) {
    const checks = criterion.checks ?? [];
    const scope = scopeByArea.get(criterion.area) ?? [];
    const areaFindings =
      !checks.some((check) => check.staticRule) || scope.length === 0 || criterion.area === WORKSPACE_AREA
        ? staticDossier.findings
        : staticDossier.findings.filter((f) => matchesAnyGlob(f.file, scope));

    const answers: Record<string, boolean | null> = {};
    for (const check of checks) {
      if (check.inventory) {
        answers[check.id] = directoryCount(check.inventory, tracked);
        continue;
      }
      if (!check.staticRule) continue;
      answers[check.id] = staticAnswer(check.staticRule, criterion.scope, areaFindings, doneTools);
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

async function run(
  srcDir: string,
  events: EventLog | undefined,
  command: string,
  timeoutMs: number,
  name: string,
) {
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
}

export async function prepareDependencies(map: HealthMap | undefined, srcDir: string, events?: EventLog) {
  if (!map?.setup) return true;
  const r = await run(srcDir, events, map.setup, 120000, "Setup");
  return !r.timedOut && r.exitCode === 0;
}

/** Only repository-authored gates execute. Identical commands share one snapshot result. */
export async function evaluateMeasuredCriteria(
  map: HealthMap,
  srcDir: string,
  events?: EventLog,
  ready = true,
  trustedProbes = false,
) {
  const answers: Record<string, Answers> = Object.create(null);
  const probes: ProbeEvidence = Object.create(null);
  const outcomes: Record<string, MeasuredOutcome> = Object.create(null);
  const evidence = { answers, probes, outcomes };
  reserveGates(map, answers, probes);
  if (!ready) return evidence;
  const commands = measurementCommands(map, trustedProbes);
  if (!commands.size) return evidence;
  events?.emit({
    type: "phase.changed",
    at: new Date().toISOString(),
    phase: "measuring",
    detail: `${commands.size} measurements`,
  });
  const results = new Map(
    await runPool(
      [...commands],
      4,
      async ([cmd, { ms, name }], i) =>
        [cmd, await run(srcDir, events, cmd, ms, `${i + 1}. ${name}`)] as const,
    ),
  );

  for (const c of map.criteria) {
    applyGates(c, results, answers[c.id]);
    if (trustedProbes) recordProbes(c, results, probes);
    const m = c.measured;
    if (!m || c.checks) continue;
    if (m.verify && !passed(results.get(m.verify))) continue;
    const r = results.get(m.command);
    if (r?.exitCode !== 0 || r.timedOut) continue;
    const last = r.stdout.trim().split("\n").at(-1);
    if (last && Number.isFinite(Number(last))) {
      const value = Number(last);
      outcomes[c.id] = { grade: gradeFromMeasuredMax(value, m.max), measured: { value, ...m } };
    }
  }
  return evidence;
}

type CommandResult = Awaited<ReturnType<typeof runCommand>>;
type Probe = NonNullable<ClauseCheck["probe"]>;
function probeCommands(probe: Probe) {
  return "commands" in probe ? probe.commands : [probe];
}
function passed(result?: CommandResult) {
  return result?.exitCode === 0 && !result.timedOut;
}

function recordProbes(
  c: HealthMap["criteria"][number],
  results: Map<string, CommandResult>,
  probes: ProbeEvidence,
) {
  for (const ch of c.checks ?? []) {
    if (!ch.probe) continue;
    const runs = probeCommands(ch.probe).map(({ command }) => results.get(command));
    const locations = new Set<string>();
    for (const r of runs) {
      if (!r) continue;
      // Only diagnostic locations may leave the local run. Never embed command output.
      for (const line of `${r.stdout}\n${r.stderr}`.match(/^[a-zA-Z0-9_@.-][a-zA-Z0-9_@./-]*:\d+(?=:)/gm) ??
        [])
        locations.add(line);
    }
    probes[`${c.id}|${ch.id}`] = {
      status: runs.some((r) => r?.timedOut) ? "timeout" : runs.every(passed) ? "exited zero" : "failed",
      locations: [...locations].slice(0, 10),
    };
  }
}
type Answers = Record<string, boolean | null>;
function commandId(id: string) {
  return /^[a-zA-Z0-9_.:-]{1,100}$/.test(id) ? id : "Measurement";
}
function measurementCommands(map: HealthMap, trustedProbes: boolean) {
  const commands = new Map<string, { ms: number; name: string }>();
  const add = (command: string, ms: number, id: string) => {
    const previous = commands.get(command);
    const name = commandId(id);
    commands.set(command, { ms: Math.max(ms, previous?.ms ?? 0), name: previous?.name ?? name });
  };
  for (const c of map.criteria) {
    addNumeric(c, add);

    for (const ch of c.checks ?? []) {
      if (trustedProbes && ch.probe)
        probeCommands(ch.probe).forEach(({ command, slow }) => {
          add(command, slow ? 600000 : 60000, `${c.id}:${ch.id}`);
        });
      if (ch.measured) {
        const { command, slow } = ch.measured;
        add(command, slow ? 600000 : 10000, `${c.id}:${ch.id}`);
      }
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

function reserveGates(map: HealthMap, answers: Record<string, Answers>, probes: ProbeEvidence) {
  for (const c of map.criteria)
    for (const ch of c.checks ?? []) {
      if (ch.measured) {
        const row = answers[c.id] ?? {};
        row[ch.id] = null;
        answers[c.id] = row;
      }
      if (ch.probe) probes[`${c.id}|${ch.id}`] = { status: "unavailable", locations: [] };
    }
}

function staticAnswer(
  rule: string,
  scope: string[] | undefined,
  areaFindings: StaticDossier["findings"],
  doneTools: Set<StaticDossier["tools"][number]["tool"]>,
) {
  const expectedTool = staticToolForRule(rule);
  if (!expectedTool || !doneTools.has(expectedTool)) {
    return null;
  }
  const hit = areaFindings.some(
    (f) =>
      (!scope || matchesAnyGlob(f.file, scope)) &&
      f.tool === expectedTool &&
      (f.rule === rule || f.tool === rule),
  );
  return !hit;
}
function addNumeric(
  c: HealthMap["criteria"][number],
  add: (command: string, ms: number, id: string) => void,
) {
  if (!c.measured || c.checks) return;
  add(c.measured.command, 30000, c.id);
  if (c.measured.verify) add(c.measured.verify, 60000, `${c.id}:verify`);
}
