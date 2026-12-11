import { useEffect, useState } from "preact/hooks";
import type { RunComparison, RunDetail, RunListEntry } from "../../../src/shared/types";

interface LoadedRun {
  detail: RunDetail;
  comparison: RunComparison | null;
}

// ponytail: unbounded per-session cache; runs are small JSON and the list is capped by history, evict if it grows.
const pending = new Map<string, Promise<LoadedRun>>();
const loaded = new Map<string, LoadedRun>();

const keyOf = (run: RunListEntry) => `${run.repo}/${run.runId}`;
const enc = encodeURIComponent;

function previousRun(run: RunListEntry, runs: RunListEntry[]): RunListEntry | null {
  const idx = runs.findIndex((r) => r.runId === run.runId && r.repo === run.repo);
  const prev = idx >= 0 ? runs[idx + 1] : undefined;
  return prev && prev.repo === run.repo ? prev : null;
}

/** Fetches a run's detail and its comparison with the previous run once per session; concurrent callers share it. */
function loadRun(run: RunListEntry, runs: RunListEntry[]): Promise<LoadedRun> {
  const key = keyOf(run);
  const hit = pending.get(key);
  if (hit) return hit;
  const base = `/api/runs/${enc(run.repo)}/`;
  const prev = previousRun(run, runs);
  const promise = Promise.all([
    fetch(`${base}${enc(run.runId)}`).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json() as Promise<RunDetail>;
    }),
    prev
      ? fetch(`${base}${enc(prev.runId)}/compare/${enc(run.runId)}`)
          .then((r) => (r.ok ? (r.json() as Promise<RunComparison>) : null))
          .catch(() => null)
      : null,
  ]).then(([detail, comparison]) => {
    const result = { detail, comparison };
    loaded.set(key, result);
    return result;
  });
  promise.catch(() => pending.delete(key));
  pending.set(key, promise);
  return promise;
}

/**
 * Detail for the shown run, served synchronously from cache when possible so hover-scrubbing is instant.
 * While a run loads, the last loaded run stays on screen (no flicker); every run of the repo prefetches in the background.
 */
export function useRunDetail(run: RunListEntry | null, runs: RunListEntry[]) {
  const [, rerender] = useState(0);
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null);
  const [last, setLast] = useState<LoadedRun | null>(null);
  const key = run ? keyOf(run) : null;
  const current = key ? (loaded.get(key) ?? null) : null;

  useEffect(() => {
    if (!run || current) return;
    let cancelled = false;
    loadRun(run, runs)
      .then(() => {
        if (!cancelled) rerender((n) => n + 1);
      })
      .catch((err: unknown) => {
        if (!cancelled && key)
          setFailed({ key, message: err instanceof Error ? err.message : "Failed to load run" });
      });
    return () => {
      cancelled = true;
    };
  }, [key, current, run, runs]);

  useEffect(() => {
    if (current) setLast(current);
  }, [current]);

  const repo = run?.repo;
  useEffect(() => {
    for (const r of runs) if (r.repo === repo) void loadRun(r, runs).catch(() => undefined);
  }, [repo, runs]);

  const shown = current ?? (run ? last : null);
  return {
    detail: shown?.detail ?? null,
    comparison: current?.comparison ?? null,
    loading: Boolean(key) && !current,
    loadError: failed && failed.key === key ? failed.message : null,
  };
}
