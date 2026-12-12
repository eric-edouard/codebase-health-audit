import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { criterionHash } from "../core/ladder";
import type { MeasuredOutcome } from "../core/merge";
import { testFile } from "../core/quotes";
import type { HealthMap, StaticDossier } from "../core/schemas";
import { matchesAnyGlob } from "../core/scope";
import type { SelectedModel } from "../discovery/tiers";
import { configurationHash } from "../git/snapshot";
import type { GraphEdge } from "../graph/digest";
import { runPool } from "../static/exec";
import { WORKSPACE_AREA } from "./workspace-area";

export const EVIDENCE_VERSION = "2.0.0/evidence-v6";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Discovery uses tracked HEAD. The worker selects against its exact snapshot.
export function selectScope(map: HealthMap, tracked: readonly string[]) {
  const included = tracked.filter((f) => !matchesAnyGlob(f, map.exclude));
  const scopes = new Map<string, string[]>();
  const excluded: { id: string; reason: string }[] = [];
  for (const area of map.areas) {
    const paths = tracked.filter((f) => matchesAnyGlob(f, area.scope));
    for (const group of Map.groupBy(
      map.criteria.filter((c) => c.area === area.key && !c.reviewSources),
      (c) => JSON.stringify(c.scope ?? []),
    ).values()) {
      const patterns = group[0]?.scope;
      const matched = patterns ? paths.filter((f) => matchesAnyGlob(f, patterns)) : paths;
      const files = matched.filter((f) => !matchesAnyGlob(f, map.exclude));
      for (const c of group) {
        scopes.set(c.id, files);
        if (!files.length)
          excluded.push({
            id: c.id,
            reason: matched.length ? "fully excluded" : "no matching tracked files",
          });
      }
    }
  }
  const criteria = map.criteria.filter((c) => c.reviewSources || scopes.get(c.id)?.length);
  return {
    included,
    scopes,
    excluded,
    map: { ...map, criteria, areas: map.areas.filter((a) => criteria.some((c) => c.area === a.key)) },
  };
}

// Explicit joint reviews can cross area boundaries, never repository exclusions.
// Every pattern must contribute. Share identical file sets across checks.
function sourceBundles(map: HealthMap, tracked: readonly string[], included: ReadonlyMap<string, string>) {
  const groups = new Map<string, { files: string[]; missing: string[]; excludedCount: number }>();
  const issues: { criterionId: string; checkId?: string; missing: string[]; excludedCount: number }[] = [];
  const bundles = new Map<string, string[]>();
  const reviews = new Map<string, string[]>();
  function resolve(include: string[], exclude: string[] = []) {
    const key = JSON.stringify([include, exclude]);
    const cached = groups.get(key);
    if (cached) return cached;
    const eligible = tracked.filter((f) => !matchesAnyGlob(f, exclude));
    const sets = include.map((pattern) => eligible.filter((f) => matchesAnyGlob(f, [pattern])));
    const matches = [...new Set(sets.flat())];
    const missing = include.filter((_, i) => !sets[i]?.length);
    const excludedCount = matches.filter((f) => !included.has(f)).length;
    const result = { files: missing.length || excludedCount ? [] : matches.sort(), missing, excludedCount };
    groups.set(key, result);
    return result;
  }
  function bind(criterionId: string, spec: { include: string[]; exclude?: string[] }, checkId?: string) {
    const { files, missing, excludedCount } = resolve(spec.include, spec.exclude);
    if (!files.length) issues.push({ criterionId, checkId, missing, excludedCount });
    return files;
  }
  for (const c of map.criteria) {
    if (c.reviewSources) reviews.set(c.id, bind(c.id, c.reviewSources));
    for (const ch of c.checks ?? []) {
      if (ch.sources) bundles.set(`${c.id}|${ch.id}`, bind(c.id, { include: ch.sources }, ch.id));
    }
  }
  return { bundles, reviews, issues };
}

// Imports outside a prompt can change the meaning of a call without changing its text.
export async function indexInputs(
  src: string,
  tracked: readonly string[],
  edges: readonly GraphEdge[],
  map: HealthMap,
  dossier: StaticDossier,
  sha: string,
  selected = selectScope(map, tracked).scopes,
  allTracked: readonly string[] = tracked,
) {
  const hashes = new Map(
    await runPool(
      tracked,
      16,
      async (file) =>
        [
          file,
          createHash("sha256")
            .update(await readFile(join(src, file)))
            .digest("hex"),
        ] as const,
    ),
  );
  const { bundles, reviews, issues } = sourceBundles(map, allTracked, hashes);
  const closure = dependencyDigest(edges, hashes, await configurationHash(src, allTracked));
  const scopes = new Map<string, string[]>();
  const inputs: Record<string, string> = Object.create(null);
  for (const area of map.areas) {
    const groups = Map.groupBy(
      map.criteria.filter((c) => c.area === area.key),
      (c) => reviews.get(c.id) ?? selected.get(c.id),
    );
    for (const [scope, criteria] of groups) {
      const files = new Set(scope);
      const tests =
        criteria[0]?.reviewSources || map.linkedTests === false
          ? []
          : edges.filter((e) => files.has(e.to) && hashes.has(e.from) && testFile.test(e.from));
      for (const t of tests) files.add(t.from);
      const paths = [...files].sort();
      const workspace = area.key === WORKSPACE_AREA;
      const findings = dossier.findings.filter((f) => workspace || files.has(f.file));
      const common = digest([
        EVIDENCE_VERSION,
        ...(map.linkedTests === false ? ["declared-tests-only"] : []),
        map.setup,
        area.scope,
        map.exclude,
        closure(paths),
        findings,
        dossier.tools.map((t) => [t.tool, t.status]),
        workspace ? sha : null,
      ]);
      criteria.forEach((c) => {
        scopes.set(c.id, paths);
        const measured = c.measured || c.checks?.some((ch) => ch.measured || ch.probe || ch.inventory);
        inputs[c.id] = digest([
          criterionHash(c),
          common,
          c.checks
            ?.filter((ch) => ch.sources)
            .map((ch) => {
              const bundle = bundles.get(`${c.id}|${ch.id}`) ?? [];
              const assigned = new Set(bundle);
              return [closure(bundle), dossier.findings.filter((f) => assigned.has(f.file))];
            }),
          c.checks?.map((ch) => ch.probe),
          measured ? [map.setup, sha] : null,
        ]);
      });
    }
  }
  return { scopes, inputs, closure, bundles, issues };
}

function dependencyDigest(edges: readonly GraphEdge[], hashes: Map<string, string>, config: string) {
  const deps = Map.groupBy(edges, (e) => e.from);
  function closure(files: readonly string[]) {
    const seen = new Set(files);
    for (const f of seen) for (const { to } of deps.get(f) ?? []) seen.add(to);
    return digest([config, [...seen].sort().map((f) => [f, hashes.get(f)])]);
  }
  return closure;
}

export function evidenceKey(
  task: { dependencyHash: string; criteria: HealthMap["criteria"]; prompt: string },
  selected: SelectedModel,
) {
  const { model, effort } = selected;
  return digest([
    EVIDENCE_VERSION,
    model.provider,
    model.cli,
    model.id,
    model.cliModel,
    effort,
    task.dependencyHash,
    task.criteria,
    task.prompt,
  ]);
}

// Count structural blockers before scoring. An assigned check still needs evidence.
export function planningCoverage(
  map: HealthMap,
  answers: Record<string, Record<string, boolean | null>>,
  measured: Record<string, MeasuredOutcome>,
  assignments: Iterable<HealthMap["criteria"][number]>,
) {
  const { assigned, assignedChecks, splitChecks } = countAssignments(assignments);
  const blockedThroughB: string[] = [];
  const blockedOnlyAtA: string[] = [];
  for (const c of map.criteria) {
    if (!c.checks) {
      if (!measured[c.id]) blockedThroughB.push(c.id);
      continue;
    }
    const missing = c.checks.filter(
      (ch) =>
        answers[c.id]?.[ch.id] === null ||
        (answers[c.id]?.[ch.id] === undefined && !assigned.get(c.id)?.has(ch.id)),
    );
    if (missing.some((ch) => ch.grade !== "A")) blockedThroughB.push(c.id);
    else if (missing.length) blockedOnlyAtA.push(c.id);
  }
  return {
    criteria: map.criteria.length,
    assignedChecks,
    splitChecks,
    blockedThroughB,
    blockedOnlyAtA,
  };
}

function countAssignments(assignments: Iterable<HealthMap["criteria"][number]>) {
  const assigned = new Map<string, Map<string, number>>();
  let assignedChecks = 0;
  let splitChecks = 0;
  for (const c of assignments) {
    const ids = assigned.get(c.id) ?? new Map<string, number>();
    for (const ch of c.checks ?? []) {
      const count = ids.get(ch.id) ?? 0;
      if (count === 0) assignedChecks++;
      if (count === 1) splitChecks++;
      ids.set(ch.id, count + 1);
    }
    assigned.set(c.id, ids);
  }
  return { assigned, assignedChecks, splitChecks };
}
