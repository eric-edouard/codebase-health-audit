import { useCallback, useEffect, useState } from "preact/hooks";
import { LiveRunView } from "./components/LiveRunView";
import { ReaderView } from "./components/ReaderView";
import type { DiscoveredProvider, DiscoveryPayload, RunListEntry } from "./types";

type Screen = "discovering" | "configure" | "running" | "reader";

interface UrlNavState {
  view: "configure" | "live" | "run";
  repo: string | null;
  run: string | null;
  cell: string | null;
}

function readUrlNav(): UrlNavState {
  const sp = new URLSearchParams(window.location.search);
  const rawView = sp.get("view");
  const repo = sp.get("repo");
  const run = sp.get("run");
  const cell = sp.get("cell");
  const view = rawView === "live" ? "live" : rawView === "run" || (repo && run) ? "run" : "configure";
  return { view, repo, run, cell };
}

function writeUrlNav(nav: UrlNavState, replace = false): void {
  const sp = new URLSearchParams();
  if (nav.view !== "configure") sp.set("view", nav.view);
  if (nav.repo) sp.set("repo", nav.repo);
  if (nav.run) sp.set("run", nav.run);
  if (nav.cell) sp.set("cell", nav.cell);
  const qs = sp.toString();
  const target = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
  const current = `${window.location.pathname}${window.location.search}`;
  if (target === current) return;
  if (replace) window.history.replaceState(null, "", target);
  else window.history.pushState(null, "", target);
}

// Stand-in until /api/runs returns the real entry (#17).
function placeholderRun(repo: string, runId: string): RunListEntry {
  return { repo, runId, sha: "", at: "", commitUrl: null, passing: 0, counted: 0, fixPacketCount: 0, areas: {} };
}

export function App() {
  const initialNav = readUrlNav();
  const [dark, setDark] = useState(false);
  const [screen, setScreen] = useState<Screen>(
    initialNav.view === "live" && initialNav.repo && initialNav.run
      ? "running"
      : initialNav.view === "run" && initialNav.repo && initialNav.run
        ? "reader"
        : "discovering",
  );
  const [probing, setProbing] = useState<Record<string, "probing" | "done">>({});
  const [providers, setProviders] = useState<DiscoveredProvider[]>([]);
  const [discovery, setDiscovery] = useState<DiscoveryPayload | null>(null);
  const [runs, setRuns] = useState<RunListEntry[]>([]);
  const [selectedRun, setSelectedRun] = useState<RunListEntry | null>(
    initialNav.view === "run" && initialNav.repo && initialNav.run
      ? placeholderRun(initialNav.repo, initialNav.run)
      : null,
  );
  const [selectedCellId, setSelectedCellId] = useState<string | null>(initialNav.cell);

  const [scorerA, setScorerA] = useState("");
  const [scorerB, setScorerB] = useState("");
  const [broadModel, setBroadModel] = useState("");
  const [modelsSource, setModelsSource] = useState<"last" | "recommended">("recommended");
  const [editingModels, setEditingModels] = useState(false);
  const [selectedAreas, setSelectedAreas] = useState<string[]>([]);
  const [selectedAngles, setSelectedAngles] = useState<string[]>([]);
  const [scopeSource, setScopeSource] = useState<"all" | "last" | "non-a" | "custom">("all");
  const [prefilledScopeRunId, setPrefilledScopeRunId] = useState<string | null>(null);
  const [includeBroad, setIncludeBroad] = useState(true);
  const [broadTouched, setBroadTouched] = useState(false);
  const [staticOnly, setStaticOnly] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [liveRun, setLiveRun] = useState<{ runId: string; repoSlug: string; streamUrl: string } | null>(
    initialNav.view === "live" && initialNav.repo && initialNav.run
      ? {
          repoSlug: initialNav.repo,
          runId: initialNav.run,
          streamUrl: `/api/runs/${encodeURIComponent(initialNav.repo)}/${encodeURIComponent(initialNav.run)}/stream`,
        }
      : null,
  );

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  const navigateTo = useCallback(
    (next: {
      screen: Screen;
      run?: RunListEntry | null;
      live?: { runId: string; repoSlug: string; streamUrl: string } | null;
      cell?: string | null;
      replace?: boolean;
    }) => {
      setScreen(next.screen);
      if (next.run !== undefined) setSelectedRun(next.run);
      if (next.live !== undefined) setLiveRun(next.live);
      if (next.cell !== undefined) setSelectedCellId(next.cell);

      const effRun = next.run !== undefined ? next.run : selectedRun;
      const effLive = next.live !== undefined ? next.live : liveRun;
      const effCell = next.cell !== undefined ? next.cell : selectedCellId;

      if (next.screen === "running" && effLive) {
        writeUrlNav({ view: "live", repo: effLive.repoSlug, run: effLive.runId, cell: effCell }, next.replace);
      } else if (next.screen === "reader" && effRun) {
        writeUrlNav({ view: "run", repo: effRun.repo, run: effRun.runId, cell: effCell }, next.replace);
      } else if (next.screen === "configure") {
        writeUrlNav({ view: "configure", repo: null, run: null, cell: null }, next.replace);
      }
    },
    [selectedRun, liveRun, selectedCellId],
  );

  const refreshRuns = useCallback(async (selectFirst = false) => {
    const res = await fetch("/api/runs");
    const data = (await res.json()) as {
      runs: RunListEntry[];
      activeRuns?: Array<{ repoSlug: string; runId: string; streamUrl: string }>;
    };
    setRuns(data.runs);
    const active = data.activeRuns?.[0] ?? null;
    if (active) setLiveRun((prev) => prev ?? active);
    const nav = readUrlNav();
    if (nav.view === "run" && nav.repo && nav.run) {
      const matched = data.runs.find((r) => r.repo === nav.repo && r.runId === nav.run);
      if (matched) setSelectedRun(matched);
    } else if (selectFirst && data.runs[0]) {
      setSelectedRun(data.runs[0]);
    }
    return data.runs;
  }, []);

  useEffect(() => {
    const onPopState = () => {
      const nav = readUrlNav();
      setSelectedCellId(nav.cell);
      if (nav.view === "live" && nav.repo && nav.run) {
        setLiveRun({
          repoSlug: nav.repo,
          runId: nav.run,
          streamUrl: `/api/runs/${encodeURIComponent(nav.repo)}/${encodeURIComponent(nav.run)}/stream`,
        });
        setScreen("running");
      } else if (nav.view === "run" && nav.repo && nav.run) {
        const matched = runs.find((r) => r.repo === nav.repo && r.runId === nav.run);
        setSelectedRun(
          matched ?? placeholderRun(nav.repo, nav.run),
        );
        setScreen("reader");
      } else {
        setScreen(discovery ? "configure" : "discovering");
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [runs, discovery]);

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
      setSelectedAreas(payload.areas ?? []);
      setSelectedAngles(payload.angles ?? []);
      setScorerA(payload.recommended?.scorerA.model.id ?? payload.models[0]?.id ?? "");
      setScorerB(payload.recommended?.scorerB.model.id ?? payload.models[1]?.id ?? "");
      setBroadModel(payload.recommended?.broad?.model.id ?? "");
      setModelsSource("recommended");
      es.close();
      setScreen((prev) => (prev === "discovering" ? "configure" : prev));
    });
    es.addEventListener("error", (ev) => {
      if (ev instanceof MessageEvent && typeof ev.data === "string") {
        try {
          const d = JSON.parse(ev.data) as { message?: string };
          setError(d.message ?? "Discovery failed");
        } catch {
          setError(ev.data);
        }
        es.close();
      }
    });
    return () => es.close();
  }, [refreshRuns]);

  const latestRepoRun = discovery ? runs.find((r) => r.repo === discovery.repoSlug) ?? null : null;
  const isPartialScope = Boolean(
    discovery &&
      ((discovery.areas && selectedAreas.length > 0 && selectedAreas.length < discovery.areas.length) ||
        (discovery.angles && selectedAngles.length > 0 && selectedAngles.length < discovery.angles.length)),
  );

  useEffect(() => {
    if (!broadTouched) setIncludeBroad(!isPartialScope);
  }, [isPartialScope, broadTouched]);

  useEffect(() => {
    if (!discovery || runs.length === 0) return;
    const lastWithModels = runs.find(
      (r) => r.repo === discovery.repoSlug && r.models?.scorerA && r.models?.scorerB,
    );
    if (!lastWithModels?.models) return;
    const knownIds = new Set(discovery.models.map((m) => m.id));
    const { scorerA: prevA, scorerB: prevB, broad: prevBroad } = lastWithModels.models;
    if (prevA && prevB && knownIds.has(prevA) && knownIds.has(prevB)) {
      setScorerA(prevA);
      setScorerB(prevB);
      if (prevBroad && knownIds.has(prevBroad)) setBroadModel(prevBroad);
      setModelsSource("last");
    }
  }, [discovery, runs]);

  useEffect(() => {
    if (!discovery || !latestRepoRun?.scoredScope || prefilledScopeRunId === latestRepoRun.runId) return;
    setPrefilledScopeRunId(latestRepoRun.runId);
    const validAreas = latestRepoRun.scoredScope.areas.filter((a) => discovery.areas?.includes(a));
    const validAngles = latestRepoRun.scoredScope.angles.filter((a) => discovery.angles?.includes(a));
    const wasPartial =
      (discovery.areas && validAreas.length > 0 && validAreas.length < discovery.areas.length) ||
      (discovery.angles && validAngles.length > 0 && validAngles.length < discovery.angles.length);
    if (wasPartial) {
      setSelectedAreas(validAreas.length > 0 ? validAreas : (discovery.areas ?? []));
      setSelectedAngles(validAngles.length > 0 ? validAngles : (discovery.angles ?? []));
      setScopeSource("last");
    }
  }, [discovery, latestRepoRun, prefilledScopeRunId]);

  const warnings: string[] = [];
  if (!staticOnly && discovery) {
    const mA = discovery.models.find((m) => m.id === scorerA);
    const mB = discovery.models.find((m) => m.id === scorerB);
    const mBroad = discovery.models.find((m) => m.id === broadModel);
    if (mA && mB && mA.cli === mB.cli) {
      warnings.push(`Scorer A and Scorer B are both on ${mA.cli}. Cross-provider pairs catch more blind spots.`);
    }
    if (mA?.tier === "fast" || mB?.tier === "fast") {
      warnings.push("Too low for primary scoring: pick Sonnet / Fable / GPT-6.1-Sol or above.");
    }
    if (includeBroad && mBroad && mBroad.tier !== "top") {
      warnings.push("Too low for Broad Read: pick Opus / Astra / Gemini-4-Neon (top tier).");
    }
  }

  const startAudit = async () => {
    setLaunching(true);
    setError(null);
    try {
      const sendAreas =
        discovery?.areas && selectedAreas.length > 0 && selectedAreas.length < discovery.areas.length
          ? selectedAreas
          : undefined;
      const sendAngles =
        discovery?.angles && selectedAngles.length > 0 && selectedAngles.length < discovery.angles.length
          ? selectedAngles
          : undefined;
      const res = await fetch("/api/runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          staticOnly,
          areas: sendAreas,
          angles: sendAngles,
          scorerA: staticOnly ? undefined : scorerA || undefined,
          scorerB: staticOnly ? undefined : scorerB || undefined,
          broadModel: staticOnly || !includeBroad ? null : broadModel || null,
        }),
      });
      const data = (await res.json()) as { runId?: string; repoSlug?: string; streamUrl?: string; error?: string };
      if (!res.ok || !data.runId || !data.streamUrl || !data.repoSlug) {
        setError(data.error ?? "Failed to launch audit");
        return;
      }
      const nextLive = { runId: data.runId, repoSlug: data.repoSlug, streamUrl: data.streamUrl };
      navigateTo({ screen: "running", live: nextLive, cell: null });
    } finally {
      setLaunching(false);
    }
  };

  return (
    <div class="min-h-screen bg-[var(--surface)] text-[var(--fg)] transition-colors">
      <div class="fixed top-5 right-6 z-40 flex items-center gap-2">
        {liveRun && screen !== "running" && (
          <button
            type="button"
            onClick={() => navigateTo({ screen: "running", cell: null })}
            class="rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 px-3.5 py-1.5 text-xs font-medium flex items-center gap-1.5 hover:bg-indigo-500/25 transition"
          >
            <span class="w-1.5 h-1.5 rounded-full bg-indigo-500 animate-pulse" />
            Live Run
          </button>
        )}
        {runs.length > 0 && screen !== "reader" && (
          <button
            type="button"
            onClick={() => navigateTo({ screen: "reader", run: selectedRun ?? runs[0] ?? null, cell: null })}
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
            <div class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">System Check</div>
            <h1 class="text-2xl font-medium tracking-tight">Identifying available harnesses & models…</h1>
          </div>
          {error && (
            <div class="rounded-xl bg-rose-500/10 text-rose-700 dark:text-rose-300 px-4 py-3 text-xs font-mono whitespace-pre-wrap">
              {error}
            </div>
          )}
          <div class="space-y-2">
            {[...new Set([...Object.keys(probing), ...providers.map((p) => p.provider)])].map((name) => {
              const p = providers.find((item) => item.provider === name);
              const state = probing[name];
              return (
                <div key={name} class="rounded-xl bg-[var(--surface-muted)] px-4 py-3 flex items-center justify-between text-sm">
                  <span>{p?.displayName ?? name}</span>
                  <span class="text-xs font-mono text-[var(--fg-muted)]">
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
            <div class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">{discovery.repoSlug}</div>
            <h1 class="text-3xl font-medium tracking-tight">Configure Audit</h1>
            <p class="text-sm text-[var(--fg-muted)]">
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
              <label class="flex items-center gap-3 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeBroad}
                  onChange={(e) => {
                    setBroadTouched(true);
                    setIncludeBroad((e.target as HTMLInputElement).checked);
                  }}
                  class="rounded"
                />
                <span>
                  Include Global Broad Read{" "}
                  <span class="text-xs text-[var(--fg-muted)]">
                    ({isPartialScope ? "recommended off for targeted runs" : "recommended for full runs"})
                  </span>
                </span>
              </label>
            )}

            {!staticOnly && !editingModels && (
              <div class="rounded-2xl bg-[var(--surface-muted)] p-4 flex items-center justify-between gap-4">
                <div class="space-y-1 min-w-0">
                  <div class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">
                    Models · {modelsSource === "last" ? "from last run" : "recommended"}
                  </div>
                  <div class="text-sm font-mono truncate">
                    {[scorerA, scorerB, includeBroad ? broadModel : null].filter(Boolean).join(" · ") || "None selected"}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingModels(true)}
                  class="shrink-0 rounded-full bg-stone-200/80 dark:bg-stone-800 px-3.5 py-1.5 text-xs hover:bg-stone-300/70 dark:hover:bg-stone-700 transition"
                >
                  Change models
                </button>
              </div>
            )}

            {!staticOnly && editingModels && (
              <div class="space-y-4 rounded-2xl bg-stone-100/60 dark:bg-stone-900/60 p-4">
                <div class="flex items-center justify-between">
                  <span class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">Select Models</span>
                  <button
                    type="button"
                    onClick={() => setEditingModels(false)}
                    class="rounded-full bg-stone-200/80 dark:bg-stone-800 px-3 py-1 text-xs hover:bg-stone-300/70 dark:hover:bg-stone-700 transition"
                  >
                    Done
                  </button>
                </div>
                {[
                  { id: "model-scorer-a", label: "Scorer A (Primary · Sonnet/Sol+)", value: scorerA, set: setScorerA, minTier: "middle" as const },
                  { id: "model-scorer-b", label: "Scorer B (Cross-Provider · Sonnet/Sol+)", value: scorerB, set: setScorerB, minTier: "middle" as const },
                  { id: "model-broad", label: "Broad Read (Opus / Top Tier+)", value: broadModel, set: setBroadModel, minTier: "top" as const },
                ].map((field) => (
                  <div key={field.id} class="space-y-1.5">
                    <label for={field.id} class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">
                      {field.label}
                    </label>
                    <select
                      id={field.id}
                      value={field.value}
                      onChange={(e) => field.set((e.target as HTMLSelectElement).value)}
                      class="w-full rounded-xl bg-stone-50 dark:bg-stone-950 px-4 py-3 text-sm outline-none"
                    >
                      <option value="">None</option>
                      {discovery.providers
                        .filter((p) => p.installed && p.models.length > 0)
                        .map((p) => (
                          <optgroup key={p.provider} label={`${p.displayName ?? p.provider} (${p.cli})`}>
                            {p.models.map((m) => {
                              const tooLow = field.minTier === "top" ? m.tier !== "top" : m.tier === "fast";
                              return (
                                <option key={m.id} value={m.id}>
                                  {m.cliModel ?? m.id} ({m.tier} · {Math.round(m.contextWindow / 1000)}k
                                  {tooLow ? " · too low" : ""})
                                </option>
                              );
                            })}
                          </optgroup>
                        ))}
                    </select>
                  </div>
                ))}
              </div>
            )}

            {discovery.areas && discovery.areas.length > 0 && (
              <div class="space-y-3 pt-1">
                {latestRepoRun && (
                  <div class="flex flex-wrap items-center gap-1.5 text-xs">
                    <span class="text-[var(--fg-muted)] mr-1">
                      Scope{scopeSource === "last" ? " · from last run" : ""}:
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedAreas(discovery.areas ?? []);
                        setSelectedAngles(discovery.angles ?? []);
                        setScopeSource("all");
                      }}
                      class="rounded-full bg-stone-200/70 dark:bg-stone-800 px-2.5 py-0.5 hover:bg-stone-300/70 dark:hover:bg-stone-700"
                    >
                      All
                    </button>
                    {latestRepoRun.scoredScope && latestRepoRun.scoredScope.areas.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedAreas(latestRepoRun.scoredScope?.areas ?? discovery.areas ?? []);
                          setSelectedAngles(latestRepoRun.scoredScope?.angles ?? discovery.angles ?? []);
                          setScopeSource("last");
                        }}
                        class="rounded-full bg-stone-200/70 dark:bg-stone-800 px-2.5 py-0.5 hover:bg-stone-300/70 dark:hover:bg-stone-700"
                      >
                        Last run
                      </button>
                    )}
                    {latestRepoRun.nonAScope && latestRepoRun.nonAScope.areas.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedAreas(latestRepoRun.nonAScope?.areas ?? discovery.areas ?? []);
                          setSelectedAngles(latestRepoRun.nonAScope?.angles ?? discovery.angles ?? []);
                          setScopeSource("non-a");
                        }}
                        class="rounded-full bg-amber-500/15 text-amber-800 dark:text-amber-200 px-2.5 py-0.5 hover:bg-amber-500/25"
                      >
                        Non-A cells
                      </button>
                    )}
                  </div>
                )}
                <div class="space-y-1.5">
                  <div class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">
                    Areas ({selectedAreas.length}/{discovery.areas.length})
                  </div>
                  <div class="flex flex-wrap gap-1.5">
                    {discovery.areas.map((area) => {
                      const active = selectedAreas.includes(area);
                      return (
                        <button
                          key={area}
                          type="button"
                          onClick={() => {
                            setScopeSource("custom");
                            setSelectedAreas((prev) =>
                              prev.includes(area) ? prev.filter((x) => x !== area) : [...prev, area],
                            );
                          }}
                          class={`px-3 py-1 rounded-full text-xs transition ${
                            active
                              ? "bg-stone-900 text-stone-50 dark:bg-stone-100 dark:text-stone-900"
                              : "bg-stone-200/60 text-[var(--fg-muted)] dark:bg-stone-800/60 dark:text-stone-400"
                          }`}
                        >
                          {area}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {discovery.angles && discovery.angles.length > 0 && (
                  <div class="space-y-1.5">
                    <div class="text-xs uppercase tracking-wider text-[var(--fg-muted)]">
                      Angles ({selectedAngles.length}/{discovery.angles.length})
                    </div>
                    <div class="flex flex-wrap gap-1.5">
                      {discovery.angles.map((angle) => {
                        const active = selectedAngles.includes(angle);
                        return (
                          <button
                            key={angle}
                            type="button"
                            onClick={() => {
                              setScopeSource("custom");
                              setSelectedAngles((prev) =>
                                prev.includes(angle) ? prev.filter((x) => x !== angle) : [...prev, angle],
                              );
                            }}
                            class={`px-3 py-1 rounded-full text-xs transition ${
                              active
                                ? "bg-stone-900 text-stone-50 dark:bg-stone-100 dark:text-stone-900"
                                : "bg-stone-200/60 text-[var(--fg-muted)] dark:bg-stone-800/60 dark:text-stone-400"
                            }`}
                          >
                            {angle}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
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
          selectedCellId={selectedCellId}
          onSelectCell={(cell) => navigateTo({ screen: "running", cell })}
          onFinished={() => {
            const finishedId = liveRun.runId;
            const finishedRepo = liveRun.repoSlug;
            setLiveRun(null);
            void refreshRuns(false).then((list) => {
              const matched = list.find((r) => r.runId === finishedId && r.repo === finishedRepo) ?? list[0] ?? null;
              navigateTo({ screen: "reader", run: matched, live: null, cell: null, replace: true });
            });
          }}
        />
      )}

      {screen === "reader" && (
        <ReaderView
          runs={runs}
          selectedRun={selectedRun}
          activeRun={liveRun}
          selectedCellId={selectedCellId}
          onSelectCell={(cell) => navigateTo({ screen: "reader", cell })}
          onSelectRun={(run) => navigateTo({ screen: "reader", run, cell: null })}
          onOpenLiveRun={() => navigateTo({ screen: "running", cell: null })}
          onStartNewRun={() => navigateTo({ screen: "configure", cell: null })}
        />
      )}
    </div>
  );
}
