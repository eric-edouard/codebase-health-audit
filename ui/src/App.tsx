import { useCallback, useEffect, useState } from "preact/hooks";
import { runStreamUrl } from "../../src/shared/policy";
import type { DiscoveredProvider, DiscoveryPayload, RunListEntry } from "../../src/shared/types";
import { ConfigureView } from "./components/ConfigureView";
import { LiveRunView } from "./components/LiveRunView";
import { ReaderView } from "./components/ReaderView";
import { transition } from "./styles";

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

function ProviderRow({
  index,
  name,
  provider: p,
  probing,
}: {
  index: number;
  name: string;
  provider: DiscoveredProvider | undefined;
  probing: boolean;
}) {
  const label = p
    ? p.installed
      ? `ready · ${p.models.length} model(s)`
      : "not installed"
    : probing
      ? "probing…"
      : "waiting…";
  return (
    <div
      style={{ "--i": index }}
      class={`animate-enter px-5 py-4 flex items-center justify-between text-[15px] transition-colors duration-500 ${
        p?.installed ? "bg-[var(--surface-raised)]" : "bg-[var(--surface-muted)]"
      }`}
    >
      <span class="font-medium flex items-center gap-3">
        <span
          class={`w-5 h-5 inline-flex items-center justify-center text-[11px] text-white ${
            p?.installed
              ? "bg-good-500 animate-pop"
              : p
                ? "bg-stone-300 dark:bg-stone-700"
                : "bg-live-500/25 animate-pulse"
          }`}
        >
          {p?.installed ? "✓" : ""}
        </span>
        {p?.displayName ?? name}
      </span>
      <span
        class={`text-sm tabular-nums ${p?.installed ? "text-good-600 dark:text-good-300" : "text-[var(--fg-muted)]"} ${
          p ? "" : "animate-pulse"
        }`}
      >
        {label}
      </span>
    </div>
  );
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
    <main class="max-w-xl mx-auto min-h-screen flex flex-col justify-center px-6 space-y-8">
      <div class="space-y-3 animate-enter">
        <div style={{ viewTransitionName: "eyebrow" }} class="section-label flex items-center gap-2">
          <span class="w-1.5 h-1.5 bg-live-500 animate-pulse" />
          System Check
        </div>
        <h1
          style={{ viewTransitionName: "hero" }}
          class="text-4xl font-semibold tracking-[-0.035em] text-balance"
        >
          Identifying available harnesses & models…
        </h1>
      </div>
      {error && (
        <div class="bg-bad-500/10 text-bad-700 dark:text-bad-300 px-4 py-3 text-xs font-mono whitespace-pre-wrap">
          {error}
        </div>
      )}
      <div class="space-y-2">
        {names.map((name, i) => (
          <ProviderRow
            key={name}
            index={i}
            name={name}
            provider={providers.find((item) => item.provider === name)}
            probing={probing[name] === "probing"}
          />
        ))}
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
    <nav class="max-w-6xl mx-auto px-6 lg:px-10 pt-4 flex items-center justify-end gap-2">
      {liveRun && screen !== "running" && (
        <button
          type="button"
          onClick={onOpenLive}
          class="bg-live-500/12 text-live-700 dark:text-live-300 px-3 py-1.5 text-xs font-medium flex items-center gap-2 hover:bg-live-500/20 transition cursor-pointer"
        >
          <span class="w-1.5 h-1.5 bg-live-500 animate-breathe" />
          Live Run
        </button>
      )}
      {runsCount > 0 && screen !== "reader" && (
        <button
          type="button"
          onClick={onOpenRuns}
          class="px-3 py-1.5 text-xs text-[var(--fg-muted)] hover:text-[var(--fg)] hover:bg-stone-200/60 dark:hover:bg-stone-800/70 transition cursor-pointer"
        >
          Previous Runs ({runsCount})
        </button>
      )}
      <button
        type="button"
        onClick={onToggleDark}
        class="px-3 py-1.5 text-xs text-[var(--fg-muted)] hover:text-[var(--fg)] hover:bg-stone-200/60 dark:hover:bg-stone-800/70 transition cursor-pointer"
      >
        {dark ? "Light" : "Dark"}
      </button>
    </nav>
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
    streamUrl: runStreamUrl(nav.repo, nav.run),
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

function findRunByNav(runs: RunListEntry[], repo: string | null, run: string | null): RunListEntry | null {
  if (!run) return null;
  if (run === "latest") {
    return repo ? (runs.find((r) => r.repo === repo) ?? null) : (runs[0] ?? null);
  }
  return runs.find((r) => (!repo || r.repo === repo) && r.runId === run) ?? null;
}

function pickRunFromNav(runs: RunListEntry[], selectFirst: boolean): RunListEntry | null {
  const url = readUrlNav();
  if (url.view === "run" && url.run) {
    return findRunByNav(runs, url.repo, url.run);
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
      } else if (nav.view === "run" && nav.run) {
        setSelectedRun(findRunByNav(runs, nav.repo, nav.run));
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

/** Every in-app navigation: updates state + URL inside a view transition (cell changes morph tile ↔ modal). */
function useNavigateTo(
  current: { selectedRun: RunListEntry | null; liveRun: LiveRunRef | null; selectedCellId: string | null },
  set: {
    setScreen: (s: Screen) => void;
    setSelectedRun: (r: RunListEntry | null) => void;
    setLiveRun: (l: LiveRunRef | null) => void;
    setSelectedCellId: (c: string | null) => void;
  },
) {
  const { selectedRun, liveRun, selectedCellId } = current;
  const { setScreen, setSelectedRun, setLiveRun, setSelectedCellId } = set;
  return useCallback(
    (next: NavUpdate) => {
      const cellChanges = next.cell !== undefined && next.cell !== selectedCellId;
      transition(
        () => {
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
        cellChanges ? { from: selectedCellId, to: next.cell ?? null } : undefined,
      );
    },
    [selectedRun, liveRun, selectedCellId, setScreen, setSelectedRun, setLiveRun, setSelectedCellId],
  );
}

function currentRepoOf(
  screen: Screen,
  liveRun: LiveRunRef | null,
  selectedRun: RunListEntry | null,
  discovery: DiscoveryPayload | null,
): string | null {
  if (screen === "running") return liveRun?.repoSlug ?? null;
  if (screen === "reader") return selectedRun?.repo ?? null;
  return discovery?.repoSlug ?? null;
}

function useLiveFinished(
  liveRun: LiveRunRef | null,
  setLiveRun: (l: LiveRunRef | null) => void,
  refreshRuns: (selectFirst?: boolean) => Promise<RunListEntry[]>,
  navigateTo: (next: NavUpdate) => void,
) {
  return useCallback(
    (resolvedRunId?: string) => {
      if (!liveRun) return;
      const targetId = resolvedRunId ?? liveRun.runId;
      const { repoSlug } = liveRun;
      setLiveRun(null);
      void refreshRuns(false).then((list) => {
        const repoList = list.filter((r) => r.repo === repoSlug);
        const matched =
          (targetId === "latest" ? repoList[0] : repoList.find((r) => r.runId === targetId)) ??
          repoList[0] ??
          null;
        navigateTo({ screen: "reader", run: matched, live: null, cell: null, replace: true });
      });
    },
    [liveRun, setLiveRun, refreshRuns, navigateTo],
  );
}

export function App() {
  const initialNav = readUrlNav();
  const { dark, toggleDark } = useDarkMode();
  const [screen, setScreen] = useState<Screen>(() => initialScreenOf(initialNav));
  const [selectedRun, setSelectedRun] = useState<RunListEntry | null>(null);
  const [selectedCellId, setSelectedCellId] = useState<string | null>(initialNav.cell);
  const [liveRun, setLiveRun] = useState<LiveRunRef | null>(() => initialLiveOf(initialNav));

  const onDiscoveryReady = useCallback(
    () => transition(() => setScreen((p) => (p === "discovering" ? "configure" : p))),
    [],
  );
  const { probing, providers, discovery, error } = useDiscoveryStream(onDiscoveryReady);
  const { runs, runsLoaded, runsError, refreshRuns } = useRunList(setLiveRun, setSelectedRun);
  const navigateTo = useNavigateTo(
    { selectedRun, liveRun, selectedCellId },
    { setScreen, setSelectedRun, setLiveRun, setSelectedCellId },
  );

  usePopStateSync({
    runs,
    hasDiscovery: Boolean(discovery),
    setSelectedCellId,
    setLiveRun,
    setSelectedRun,
    setScreen,
  });

  const currentRepo = currentRepoOf(screen, liveRun, selectedRun, discovery);
  const scopedRuns = currentRepo ? runs.filter((r) => r.repo === currentRepo) : runs;
  const latestRepoRun = discovery ? (runs.find((r) => r.repo === discovery.repoSlug) ?? null) : null;
  const handleLiveFinished = useLiveFinished(liveRun, setLiveRun, refreshRuns, navigateTo);

  const openScopedRuns = () => {
    const target =
      (selectedRun && (!currentRepo || selectedRun.repo === currentRepo) ? selectedRun : null) ??
      scopedRuns[0] ??
      null;
    if (target) navigateTo({ screen: "reader", run: target, cell: null });
  };

  return (
    <div class="min-h-screen bg-[var(--surface)] text-[var(--fg)] transition-colors">
      <TopNav
        dark={dark}
        screen={screen}
        liveRun={liveRun}
        runsCount={scopedRuns.length}
        onToggleDark={toggleDark}
        onOpenLive={() => navigateTo({ screen: "running", cell: null })}
        onOpenRuns={openScopedRuns}
      />
      {runsError && (
        <div class="max-w-5xl mx-auto px-6 pt-4 text-xs text-bad-700 dark:text-bad-300">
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
