import { useCallback, useEffect, useState } from "preact/hooks";
import { LiveRunView } from "./components/LiveRunView";
import { ReaderView } from "./components/ReaderView";
import type { DiscoveredProvider, DiscoveryPayload, RunListEntry } from "./types";

type Screen = "discovering" | "configure" | "running" | "reader";

export function App() {
  const [dark, setDark] = useState(false);
  const [screen, setScreen] = useState<Screen>("discovering");
  const [probing, setProbing] = useState<Record<string, "probing" | "done">>({});
  const [providers, setProviders] = useState<DiscoveredProvider[]>([]);
  const [discovery, setDiscovery] = useState<DiscoveryPayload | null>(null);
  const [runs, setRuns] = useState<RunListEntry[]>([]);
  const [selectedRun, setSelectedRun] = useState<RunListEntry | null>(null);

  const [scorerA, setScorerA] = useState("");
  const [scorerB, setScorerB] = useState("");
  const [broadModel, setBroadModel] = useState("");
  const [staticOnly, setStaticOnly] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [liveRun, setLiveRun] = useState<{ runId: string; repoSlug: string; streamUrl: string } | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  const refreshRuns = useCallback(async (selectFirst = false) => {
    const res = await fetch("/api/runs");
    const data = (await res.json()) as { runs: RunListEntry[] };
    setRuns(data.runs);
    if (selectFirst && data.runs[0]) setSelectedRun(data.runs[0]);
  }, []);

  useEffect(() => {
    void refreshRuns(true);
    const es = new EventSource("/api/discover/stream");
    es.addEventListener("provider.probing", (e) => {
      const { provider } = JSON.parse((e as MessageEvent).data) as { provider: string };
      setProbing((prev) => ({ ...prev, [provider]: "probing" }));
    });
    es.addEventListener("provider.done", (e) => {
      const p = JSON.parse((e as MessageEvent).data) as DiscoveredProvider;
      setProbing((prev) => ({ ...prev, [p.provider]: "done" }));
      setProviders((prev) => [...prev.filter((x) => x.provider !== p.provider), p]);
    });
    es.addEventListener("discover.done", (e) => {
      const payload = JSON.parse((e as MessageEvent).data) as DiscoveryPayload;
      setDiscovery(payload);
      setScorerA(payload.recommended?.scorerA.model.id ?? payload.models[0]?.id ?? "");
      setScorerB(payload.recommended?.scorerB.model.id ?? payload.models[1]?.id ?? "");
      setBroadModel(payload.recommended?.broad?.model.id ?? "");
      es.close();
      setScreen("configure");
    });
    return () => es.close();
  }, [refreshRuns]);

  const warnings: string[] = [];
  if (!staticOnly && discovery) {
    const mA = discovery.models.find((m) => m.id === scorerA);
    const mB = discovery.models.find((m) => m.id === scorerB);
    const mBroad = discovery.models.find((m) => m.id === broadModel);
    if (mA && mB && mA.provider === mB.provider) {
      warnings.push(`Scorer A and Scorer B are both on ${mA.provider}. Cross-provider pairs catch more blind spots.`);
    }
    if (mA?.tier === "fast" || mB?.tier === "fast") {
      warnings.push("Fast-tier models may miss subtle architectural issues as primary scorers.");
    }
    if (mBroad?.tier === "fast") {
      warnings.push("Broad Read works best with a top-tier reasoning model.");
    }
  }

  const startAudit = async () => {
    setLaunching(true);
    setError(null);
    try {
      const res = await fetch("/api/runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          staticOnly,
          scorerA: staticOnly ? undefined : scorerA || undefined,
          scorerB: staticOnly ? undefined : scorerB || undefined,
          broadModel: staticOnly ? null : broadModel || null,
        }),
      });
      const data = (await res.json()) as { runId?: string; repoSlug?: string; streamUrl?: string; error?: string };
      if (!res.ok || !data.runId || !data.streamUrl || !data.repoSlug) {
        setError(data.error ?? "Failed to launch audit");
        return;
      }
      setLiveRun({ runId: data.runId, repoSlug: data.repoSlug, streamUrl: data.streamUrl });
      setScreen("running");
    } finally {
      setLaunching(false);
    }
  };

  return (
    <div class="min-h-screen transition-colors">
      <div class="fixed top-5 right-6 z-40 flex items-center gap-2">
        {runs.length > 0 && screen !== "reader" && screen !== "running" && (
          <button
            type="button"
            onClick={() => setScreen("reader")}
            class="rounded-full bg-stone-200/70 dark:bg-stone-800/80 px-3.5 py-1.5 text-xs hover:bg-stone-200 dark:hover:bg-stone-700 transition"
          >
            Previous Runs ({runs.length})
          </button>
        )}
        <button
          type="button"
          onClick={() => setDark((d) => !d)}
          class="rounded-full bg-stone-200/70 dark:bg-stone-800/80 px-3.5 py-1.5 text-xs hover:bg-stone-200 dark:hover:bg-stone-700 transition"
        >
          {dark ? "Light" : "Dark"}
        </button>
      </div>

      {screen === "discovering" && (
        <main class="max-w-xl mx-auto min-h-screen flex flex-col justify-center px-6 space-y-6">
          <div class="space-y-2">
            <div class="text-xs uppercase tracking-wider text-stone-500">System Check</div>
            <h1 class="text-2xl font-medium tracking-tight">Identifying available harnesses & models…</h1>
          </div>
          <div class="space-y-2">
            {["anthropic", "openai", "google", "cursor"].map((name) => {
              const p = providers.find((item) => item.provider === name);
              const state = probing[name];
              return (
                <div key={name} class="rounded-xl bg-stone-100/80 dark:bg-stone-900/80 px-4 py-3 flex items-center justify-between text-sm">
                  <span class="capitalize">{name}</span>
                  <span class="text-xs font-mono text-stone-500">
                    {p
                      ? p.installed
                        ? `ready · ${p.models.length} model(s)`
                        : "not installed"
                      : state === "probing"
                        ? "probing…"
                        : "waiting…"}
                  </span>
                </div>
              );
            })}
          </div>
        </main>
      )}

      {screen === "configure" && discovery && (
        <main class="max-w-xl mx-auto min-h-screen flex flex-col justify-center px-6 py-16 space-y-8">
          <div class="space-y-2">
            <div class="text-xs uppercase tracking-wider text-stone-500">{discovery.repoSlug}</div>
            <h1 class="text-3xl font-medium tracking-tight">Configure Audit</h1>
            <p class="text-sm text-stone-500">
              {discovery.models.length} local model(s) detected across{" "}
              {discovery.providers.filter((p) => p.installed).length} installed harness(es).
            </p>
          </div>

          <div class="space-y-4">
            <label class="flex items-center gap-3 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={staticOnly}
                onChange={(e) => setStaticOnly((e.target as HTMLInputElement).checked)}
                class="rounded"
              />
              <span>Static engine only (0 LLM tokens — linters + import graph)</span>
            </label>

            {!staticOnly && (
              <div class="space-y-4">
                {[
                  { label: "Scorer A (Primary)", value: scorerA, set: setScorerA },
                  { label: "Scorer B (Cross-Provider)", value: scorerB, set: setScorerB },
                  { label: "Broad Read (Top Tier)", value: broadModel, set: setBroadModel },
                ].map((field) => (
                  <div key={field.label} class="space-y-1.5">
                    <label class="text-xs uppercase tracking-wider text-stone-500">{field.label}</label>
                    <select
                      value={field.value}
                      onChange={(e) => field.set((e.target as HTMLSelectElement).value)}
                      class="w-full rounded-xl bg-stone-100 dark:bg-stone-900 px-4 py-3 text-sm outline-none"
                    >
                      <option value="">None</option>
                      {discovery.models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.id} — {m.provider} ({m.tier})
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            )}

            {warnings.length > 0 && (
              <div class="rounded-xl bg-amber-500/10 text-amber-800 dark:text-amber-200 p-4 text-xs space-y-1">
                {warnings.map((w) => (
                  <div key={w}>{w}</div>
                ))}
              </div>
            )}

            {error && <div class="rounded-xl bg-rose-500/10 text-rose-700 dark:text-rose-300 p-4 text-xs">{error}</div>}
          </div>

          <button
            type="button"
            disabled={launching}
            onClick={() => void startAudit()}
            class="w-full rounded-2xl bg-stone-900 text-stone-50 dark:bg-stone-100 dark:text-stone-900 py-4 text-sm font-medium hover:opacity-90 disabled:opacity-50 transition"
          >
            {launching ? "Starting audit…" : "Start Audit"}
          </button>
        </main>
      )}

      {screen === "running" && liveRun && (
        <LiveRunView
          repoSlug={liveRun.repoSlug}
          runId={liveRun.runId}
          streamUrl={liveRun.streamUrl}
          onFinished={() => {
            void refreshRuns(true).then(() => setScreen("reader"));
          }}
        />
      )}

      {screen === "reader" && (
        <ReaderView
          runs={runs}
          selectedRun={selectedRun}
          onSelectRun={setSelectedRun}
          onStartNewRun={() => setScreen("configure")}
        />
      )}
    </div>
  );
}
