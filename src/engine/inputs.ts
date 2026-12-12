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

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Discovery uses tracked HEAD. The worker selects against its exact snapshot.
export function selectScope(map: HealthMap, tracked: readonly string[]) {
  const included = tracked.filter((f) => !matchesAnyGlob(f, map.exclude));
  const scopes = new Map<string, string[]>();
  const excluded: { id: string; reason: string }[] = [];
  for (const area of map.areas) {
    const paths = tracked.filter((f) => matchesAnyGlob(f, area.scope));
    for (const group of Map.groupBy(
      map.criteria.filter((c) => c.area === area.key),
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
  const criteria = map.criteria.filter((c) => scopes.get(c.id)?.length);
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
  const groups = new Map<string, string[]>();
  const bundles = new Map<string, string[]>();
  for (const c of map.criteria)
    for (const ch of c.checks ?? []) {
      if (!ch.sources) continue;
      const key = JSON.stringify(ch.sources);
      let files = groups.get(key);
      if (!files) {
        const sets = ch.sources.map((pattern) => tracked.filter((f) => matchesAnyGlob(f, [pattern])));
        const matches = [...new Set(sets.flat())];
        files = sets.every((s) => s.length) && matches.every((f) => included.has(f)) ? matches.sort() : [];
        groups.set(key, files);
      }
      bundles.set(`${c.id}|${ch.id}`, files);
    }
  return bundles;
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
  const bundles = sourceBundles(map, allTracked, hashes);
  const closure = dependencyDigest(edges, hashes, await configurationHash(src, allTracked));
  const scopes = new Map<string, string[]>();
  const inputs: Record<string, string> = Object.create(null);
  for (const area of map.areas) {
    const groups = Map.groupBy(
      map.criteria.filter((c) => c.area === area.key),
      (c) => selected.get(c.id),
    );
    for (const [scope, criteria] of groups) {
      const files = new Set(scope);
      const tests =
        map.linkedTests === false
          ? []
          : edges.filter((e) => files.has(e.to) && hashes.has(e.from) && testFile.test(e.from));
      for (const t of tests) files.add(t.from);
      const paths = [...files].sort();
      const workspace = area.key === WORKSPACE_AREA;
      const findings = dossier.findings.filter((f) => workspace || files.has(f.file));
      const common = digest([
        "evidence-v4",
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
  return { scopes, inputs, closure, bundles };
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
  const assigned = new Map<string, Set<string>>();
  for (const c of assignments) {
    const ids = assigned.get(c.id) ?? new Set<string>();
    for (const ch of c.checks ?? []) ids.add(ch.id);
    assigned.set(c.id, ids);
  }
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
  return { criteria: map.criteria.length, blockedThroughB, blockedOnlyAtA };
}
