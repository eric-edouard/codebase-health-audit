import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { matchesAnyGlob } from "../core/batches";
import { criterionHash } from "../core/ladder";
import type { HealthMap, StaticDossier } from "../core/schemas";
import type { SelectedModel } from "../discovery/tiers";
import type { GraphEdge } from "../graph/digest";
import { runPool } from "../static/exec";
import { WORKSPACE_AREA } from "./workspace-area";

export function groupBy<T, K>(items: T[], key: (item: T) => K) {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = groups.get(k) ?? [];
    list.push(item);
    groups.set(k, list);
  }
  return groups;
}
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Imports outside a prompt can change the meaning of a call without changing its text.
export async function indexInputs(
  src: string,
  tracked: readonly string[],
  edges: readonly GraphEdge[],
  map: HealthMap,
  dossier: StaticDossier,
  sha: string,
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
  const closure = dependencyDigest(edges, hashes);
  const scopes = new Map<string, string[]>();
  const inputs: Record<string, string> = Object.create(null);
  const testFile = /(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
  for (const area of map.areas) {
    const areaFiles = tracked.filter((f) => matchesAnyGlob(f, area.scope));
    const groups = groupBy(
      map.criteria.filter((c) => c.area === area.key),
      (c) => JSON.stringify(c.scope ?? []),
    );
    for (const criteria of groups.values()) {
      const patterns = criteria[0]?.scope;
      const files = new Set(patterns ? areaFiles.filter((f) => matchesAnyGlob(f, patterns)) : areaFiles);
      const tests = edges.filter((e) => files.has(e.to) && testFile.test(e.from));
      for (const t of tests) files.add(t.from);
      const paths = [...files].sort();
      const workspace = area.key === WORKSPACE_AREA;
      const findings = dossier.findings.filter((f) => workspace || files.has(f.file));
      const common = digest([
        area.scope,
        map.exclude,
        closure(paths),
        findings,
        dossier.tools.map((t) => [t.tool, t.status]),
        workspace ? sha : null,
      ]);
      criteria.forEach((c) => {
        scopes.set(c.id, paths);
        const measured = c.measured || c.checks?.some((ch) => ch.measured);
        inputs[c.id] = digest([
          criterionHash(c),
          common,
          c.checks?.map((ch) => ch.probe),
          measured ? [map.setup, sha] : null,
        ]);
      });
    }
  }
  return { scopes, inputs, closure };
}

function dependencyDigest(edges: readonly GraphEdge[], hashes: Map<string, string>) {
  const deps = new Map<string, string[]>();
  for (const { from, to } of edges) {
    const list = deps.get(from) ?? [];
    list.push(to);
    deps.set(from, list);
  }
  function closure(files: readonly string[]) {
    const seen = new Set(files);
    for (const f of seen) for (const to of deps.get(f) ?? []) seen.add(to);
    return digest([...seen].sort().map((f) => [f, hashes.get(f)]));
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
