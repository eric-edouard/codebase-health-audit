import { useCallback, useEffect, useState } from "preact/hooks";
import type { DiscoveredProvider, DiscoveryPayload, RunListEntry } from "../../src/shared/types";
import { ConfigureView } from "./components/ConfigureView";
import { LiveRunView } from "./components/LiveRunView";
import { ReaderView } from "./components/ReaderView";

type Screen = "discovering" | "configure" | "running" | "reader";

interface UrlNavState {
  view: "configure" | "live" | "run";
  repo: string | null;
  run: string | null;
  cell: string | null;
}

interface LiveRunRef {
  runId: string;
  repoSlug: string;
  streamUrl: string;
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
  if (target === `${window.location.pathname}${window.location.search}`) return;
  if (replace) window.history.replaceState(null, "", target);
  else window.history.pushState(null, "", target);
}

function DiscoveringView({
  probing,
  providers,
  error,
}: {
  probing: Record<string, "probing" | "done">;
  providers: DiscoveredProvider[];
  error: string | null;
}) {
  const names = [...new Set([...Object.keys(probing), ...providers.map((p) => p.provider)])];
  return (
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
        {names.map((name) => {
          const p = providers.find((item) => item.provider === name);
          const state = probing[name];
          const label = p
            ? p.installed
              ? `ready · ${p.models.length} model(s)`
              : "not installed"
            : state === "probing"
              ? "probing…"
              : "waiting…";
          return (
            <div
              key={name}
              class="rounded-xl bg-[var(--surface-muted)] px-4 py-3 flex items-center justify-between text-sm"
            >
              <span>{p?.displayName ?? name}</span>
              <span class="text-xs font-mono text-[var(--fg-muted)]">{label}</span>
            </div>
          );
        })}
      </div>
    </main>
  );
}

function TopNav({
  dark,
  screen,
  liveRun,
  runsCount,
  onToggleDark,
  onOpenLive,
  onOpenRuns,
}: {
  dark: boolean;
  screen: Screen;
  liveRun: LiveRunRef | null;
  runsCount: number;
  onToggleDark: () => void;
  onOpenLive: () => void;
  onOpenRuns: () => void;
}) {
  return (
    <div class="fixed top-5 right-6 z-40 flex items-center gap-2">
      {liveRun && screen !== "running" && (
        <button
          type="button"
          onClick={onOpenLive}
          class="rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 px-3.5 py-1.5 text-xs font-medium flex items-center gap-1.5 hover:bg-indigo-500/25 transition"
        >
          <span class="w-1.5 h-1.5 rounded-full bg-indigo-500 animate-pulse" />
          Live Run
        </button>
      )}
      {runsCount > 0 && screen !== "reader" && (
        <button
          type="button"
          onClick={onOpenRuns}
          class="rounded-full bg-stone-200/70 dark:bg-stone-800/80 px-3.5 py-1.5 text-xs hover:bg-stone-200 dark:hover:bg-stone-700 transition"
        >
          Previous Runs ({runsCount})
        </button>
      )}
      <button
        type="button"
        onClick={onToggleDark}
        class="rounded-full bg-stone-200/70 dark:bg-stone-800/80 px-3.5 py-1.5 text-xs hover:bg-stone-200 dark:hover:bg-stone-700 transition"
      >
        {dark ? "Light" : "Dark"}
      </button>
    </div>
  );
}

function initialScreenOf(nav: UrlNavState): Screen {
  if (nav.view === "live" && nav.repo && nav.run) return "running";
  if (nav.view === "run" && nav.repo && nav.run) return "reader";
  return "discovering";
}

function initialLiveOf(nav: UrlNavState): LiveRunRef | null {
  if (nav.view !== "live" || !nav.repo || !nav.run) return null;
  return {
    repoSlug: nav.repo,
    runId: nav.run,
    streamUrl: `/api/runs/${encodeURIComponent(nav.repo)}/${encodeURIComponent(nav.run)}/stream`,
  };
}

function syncUrl(
  screen: Screen,
  effRun: RunListEntry | null,
  effLive: LiveRunRef | null,
  effCell: string | null,
  replace?: boolean,
): void {
  if (screen === "running" && effLive) {
    writeUrlNav({ view: "live", repo: effLive.repoSlug, run: effLive.runId, cell: effCell }, replace);
  } else if (screen === "reader" && effRun) {
    writeUrlNav({ view: "run", repo: effRun.repo, run: effRun.runId, cell: effCell }, replace);
  } else if (screen === "configure") {
    writeUrlNav({ view: "configure", repo: null, run: null, cell: null }, replace);
  }
}

function useDiscoveryStream(onReady: (payload: DiscoveryPayload) => void) {
  const [probing, setProbing] = useState<Record<string, "probing" | "done">>({});
  const [providers, setProviders] = useState<DiscoveredProvider[]>([]);
  const [discovery, setDiscovery] = useState<DiscoveryPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const es = new EventSource("/api/discover/stream");
    es.addEventListener("provider.probing", (msg) => {
      const ev = JSON.parse((msg as MessageEvent).data) as { provider?: string };
      if (ev.provider) setProbing((prev) => ({ ...prev, [ev.provider as string]: "probing" }));
    });
    es.addEventListener("provider.done", (msg) => {
      const ready = JSON.parse((msg as MessageEvent).data) as DiscoveredProvider;
      setProbing((prev) => ({ ...prev, [ready.provider]: "done" }));
      setProviders((prev) => [...prev.filter((p) => p.provider !== ready.provider), ready]);
    });
    es.addEventListener("discover.done", (msg) => {
      const payload = JSON.parse((msg as MessageEvent).data) as DiscoveryPayload;
      setDiscovery(payload);
      onReady(payload);
      es.close();
    });
    es.addEventListener("error", (msg) => {
      const raw = (msg as MessageEvent).data;
      if (typeof raw === "string") {
        const ev = JSON.parse(raw) as { message?: string };
        setError(ev.message ?? "Discovery failed");
      } else {
        setError("Discovery stream disconnected — refresh to retry.");
      }
      es.close();
    });
    return () => es.close();
  }, [onReady]);

  return { probing, providers, discovery, error };
}

function pickRunFromNav(runs: RunListEntry[], selectFirst: boolean): RunListEntry | null {
  const url = readUrlNav();
  if (url.view === "run" && url.repo && url.run) {
    return runs.find((r) => r.repo === url.repo && r.runId === url.run) ?? null;
  }
  return selectFirst ? (runs[0] ?? null) : null;
}

function useRunList(
  setLiveRun: (fn: (prev: LiveRunRef | null) => LiveRunRef | null) => void,
  setSelectedRun: (run: RunListEntry | null) => void,
) {
  const [runs, setRuns] = useState<RunListEntry[]>([]);
  const [runsLoaded, setRunsLoaded] = useState(false);
  const [runsError, setRunsError] = useState<string | null>(null);
  const refreshRuns = useCallback(
    async (selectFirst = false) => {
      try {
        const res = await fetch("/api/runs");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { runs: RunListEntry[]; activeRuns?: LiveRunRef[] };
        setRunsError(null);
        setRuns(data.runs);
        const active = data.activeRuns?.[0] ?? null;
        if (active) setLiveRun((prev) => prev ?? active);
        const picked = pickRunFromNav(data.runs, selectFirst);
        if (picked) setSelectedRun(picked);
        return data.runs;
      } catch (err) {
        setRunsError(err instanceof Error ? err.message : "Failed to load runs");
        return [];
      } finally {
        setRunsLoaded(true);
      }
    },
    [setLiveRun, setSelectedRun],
  );
  useEffect(() => {
    void refreshRuns(false);
  }, [refreshRuns]);
  return { runs, runsLoaded, runsError, refreshRuns };
}

function usePopStateSync(opts: {
  runs: RunListEntry[];
  hasDiscovery: boolean;
  setSelectedCellId: (id: string | null) => void;
  setLiveRun: (live: LiveRunRef | null) => void;
  setSelectedRun: (run: RunListEntry | null) => void;
  setScreen: (s: Screen) => void;
}) {
  const { runs, hasDiscovery, setSelectedCellId, setLiveRun, setSelectedRun, setScreen } = opts;
  useEffect(() => {
    const onPopState = () => {
      const nav = readUrlNav();
      setSelectedCellId(nav.cell);
      if (nav.view === "live" && nav.repo && nav.run) {
        setLiveRun(initialLiveOf(nav));
        setScreen("running");
      } else if (nav.view === "run" && nav.repo && nav.run) {
        setSelectedRun(runs.find((r) => r.repo === nav.repo && r.runId === nav.run) ?? null);
        setScreen("reader");
      } else {
        setScreen(hasDiscovery ? "configure" : "discovering");
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [runs, hasDiscovery, setSelectedCellId, setLiveRun, setSelectedRun, setScreen]);
}

function useDarkMode() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);
  return { dark, toggleDark: () => setDark((d) => !d) };
}

interface NavUpdate {
  screen: Screen;
  run?: RunListEntry | null;
  live?: LiveRunRef | null;
  cell?: string | null;
  replace?: boolean;
}

export function App() {
  const initialNav = readUrlNav();
  const { dark, toggleDark } = useDarkMode();
  const [screen, setScreen] = useState<Screen>(() => initialScreenOf(initialNav));
  const [selectedRun, setSelectedRun] = useState<RunListEntry | null>(null);
  const [selectedCellId, setSelectedCellId] = useState<string | null>(initialNav.cell);
  const [liveRun, setLiveRun] = useState<LiveRunRef | null>(() => initialLiveOf(initialNav));

  const onDiscoveryReady = useCallback(() => setScreen((p) => (p === "discovering" ? "configure" : p)), []);
  const { probing, providers, discovery, error } = useDiscoveryStream(onDiscoveryReady);
  const { runs, runsLoaded, runsError, refreshRuns } = useRunList(setLiveRun, setSelectedRun);

  const navigateTo = useCallback(
    (next: NavUpdate) => {
      setScreen(next.screen);
      if (next.run !== undefined) setSelectedRun(next.run);
      if (next.live !== undefined) setLiveRun(next.live);
      if (next.cell !== undefined) setSelectedCellId(next.cell);
      syncUrl(
        next.screen,
        next.run !== undefined ? next.run : selectedRun,
        next.live !== undefined ? next.live : liveRun,
        next.cell !== undefined ? next.cell : selectedCellId,
        next.replace,
      );
    },
    [selectedRun, liveRun, selectedCellId],
  );

  usePopStateSync({
    runs,
    hasDiscovery: Boolean(discovery),
    setSelectedCellId,
    setLiveRun,
    setSelectedRun,
    setScreen,
  });

  const latestRepoRun = discovery ? (runs.find((r) => r.repo === discovery.repoSlug) ?? null) : null;

  const handleLiveFinished = useCallback(() => {
    if (!liveRun) return;
    const { runId, repoSlug } = liveRun;
    setLiveRun(null);
    void refreshRuns(false).then((list) => {
      const matched = list.find((r) => r.runId === runId && r.repo === repoSlug) ?? list[0] ?? null;
      navigateTo({ screen: "reader", run: matched, live: null, cell: null, replace: true });
    });
  }, [liveRun, refreshRuns, navigateTo]);

  return (
    <div class="min-h-screen bg-[var(--surface)] text-[var(--fg)] transition-colors">
      <TopNav
        dark={dark}
        screen={screen}
        liveRun={liveRun}
        runsCount={runs.length}
        onToggleDark={toggleDark}
        onOpenLive={() => navigateTo({ screen: "running", cell: null })}
        onOpenRuns={() => navigateTo({ screen: "reader", run: selectedRun ?? runs[0] ?? null, cell: null })}
      />
      {runsError && (
        <div class="max-w-5xl mx-auto px-6 pt-4 text-xs text-rose-700 dark:text-rose-300">
          Could not load audit runs: {runsError}
        </div>
      )}
      {screen === "discovering" && <DiscoveringView probing={probing} providers={providers} error={error} />}
      {screen === "configure" && discovery && (
        <ConfigureView
          discovery={discovery}
          latestRepoRun={latestRepoRun}
          onLaunched={(nextLive) => navigateTo({ screen: "running", live: nextLive, cell: null })}
        />
      )}
      {screen === "running" && liveRun && (
        <LiveRunView
          repoSlug={liveRun.repoSlug}
          runId={liveRun.runId}
          streamUrl={liveRun.streamUrl}
          selectedCellId={selectedCellId}
          onSelectCell={(cell) => navigateTo({ screen: "running", cell })}
          onFinished={handleLiveFinished}
        />
      )}
      {screen === "reader" && (
        <ReaderView
          runs={runs}
          runsLoaded={runsLoaded}
          selectedRun={selectedRun}
          activeRun={liveRun}
          selectedCellId={selectedCellId}
          onSelectCell={(cell) => navigateTo({ screen: "reader", cell })}
          onSelectRun={(run) => navigateTo({ screen: "reader", run, cell: null })}
          onOpenLiveRun={() => navigateTo({ screen: "running", cell: null })}
          onStartNewRun={() => navigateTo({ screen: discovery ? "configure" : "discovering", cell: null })}
        />
      )}
    </div>
  );
}
