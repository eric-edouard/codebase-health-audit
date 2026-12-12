import { useEffect, useState } from "preact/hooks";
import type { RunComparison, RunDetail, RunListEntry } from "../../../src/shared/types";

// Key by the entire request so a late response never appears under a different selection.
function useResource<T>(path: string | null) {
  const [result, setResult] = useState<{ path: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    fetch(path, { signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw Error("HTTP " + r.status);
        const data = (await r.json()) as T;
        if (!controller.signal.aborted) setResult({ path, data });
      })
      .catch((err) => {
        if (!controller.signal.aborted) setResult({ path, error: String(err) });
      });
    return () => controller.abort();
  }, [path]);
  return result?.path === path ? result : undefined;
}

export function useRunDetail(run: RunListEntry, base: string) {
  const root = "/api/runs/" + encodeURIComponent(run.repo) + "/";
  const id = encodeURIComponent(run.runId);
  const report = useResource<RunDetail>(root + id);
  const delta = useResource<RunComparison>(base ? root + encodeURIComponent(base) + "/compare/" + id : null);
  return {
    detail: report?.data,
    comparison: delta?.data,
    loading: !report,
    loadError: report?.error,
    compareError: delta?.error,
  };
}
