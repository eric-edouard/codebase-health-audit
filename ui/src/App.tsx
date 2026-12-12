import { useCallback, useEffect, useState } from "preact/hooks";
import { shortDate } from "../../src/shared/policy";
import type { DiscoveredProvider, DiscoveryPayload, RunListEntry } from "../../src/shared/types";
import { ConfigureView } from "./components/ConfigureView";
import { RunWorkspace } from "./components/Explorer";
import { LiveRunView } from "./components/LiveRunView";
import { ReaderView } from "./components/ReaderView";

import { transition } from "./styles";

interface UrlNavState {
  view: "configure" | "live" | "run" | "history";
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
  const view =
    rawView === "live" || rawView === "history"
      ? rawView
      : rawView === "run" || (repo && run)
        ? "run"
        : "configure";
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
    <main class="max-w-xl mx-auto audit-setup">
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

function useDiscoveryStream() {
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
      transition(() => setDiscovery(payload));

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
  }, []);

  return { probing, providers, discovery, error };
}

function useDarkMode() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);
  return { dark, toggleDark: () => setDark((d) => !d) };
}

interface PendingRun extends LiveRunRef {
  phase?: string;
  error?: string;
  lastEventAt?: string;
}
interface RunIndex {
  runs: RunListEntry[];
  activeRuns?: PendingRun[];
  stalledRuns?: PendingRun[];
  failedRuns?: PendingRun[];
}

function Setup({ runs, launch }: { runs: RunListEntry[]; launch: (run: LiveRunRef) => void }) {
  const { discovery, ...status } = useDiscoveryStream();
  return discovery ? (
    <ConfigureView
      discovery={discovery}
      latestRepoRun={runs.find((r) => r.repo === discovery.repoSlug) ?? null}
      onLaunched={launch}
    />
  ) : (
    <DiscoveringView {...status} />
  );
}

function useIndex({ view, repo, run }: UrlNavState) {
  const [index, setIndex] = useState<RunIndex>();
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    let timer: number;
    async function refresh() {
      try {
        const res = await fetch("/api/runs", { signal: abort.signal });
        if (!res.ok) throw Error(`HTTP ${res.status}`);
        const list = (await res.json()) as RunIndex;
        if (!abort.signal.aborted) {
          setIndex(list);
          setError("");
        }
      } catch (err) {
        if (!abort.signal.aborted) setError(String(err));
      }
      if (!abort.signal.aborted) timer = window.setTimeout(refresh, 5000);
    }
    void refresh();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [view, repo, run]);
  return { index, error };
}
function AuditNav({
  nav,
  index,
  error,
  openLive,
  navigate,
  dark,
  toggleDark,
}: {
  nav: UrlNavState;
  index?: RunIndex;
  error: string;
  openLive: (r: LiveRunRef) => void;
  navigate: (next: UrlNavState) => void;
  dark: boolean;
  toggleDark: () => void;
}) {
  const { view, run, repo } = nav;
  const active = index?.activeRuns ?? [];
  const otherLive = active.filter(
    (r) => view !== "live" || (run && (r.repoSlug !== repo || r.runId !== run)),
  );
  const historyCount =
    (index?.runs.length ?? 0) + (index?.stalledRuns?.length ?? 0) + (index?.failedRuns?.length ?? 0);
  const go = (target: UrlNavState["view"]) => navigate({ view: target, repo: null, run: null, cell: null });
  return (
    <nav aria-label="Audit" class="audit-nav">
      {otherLive.length > 0 && (
        <button
          class="live-link"
          type="button"
          onClick={() => {
            const [only] = otherLive;
            if (only && otherLive.length === 1) openLive(only);
            else go("live");
          }}
        >
          <span class="inline-block w-1.5 h-1.5 bg-live-500 animate-breathe mr-2" />
          {otherLive.length === 1 ? "Live run" : `Live runs (${otherLive.length})`}
        </button>
      )}
      {view !== "history" && (historyCount > 0 || error) && (
        <button type="button" onClick={() => go("history")}>
          {error ? "History unavailable" : `Previous runs (${historyCount})`}
        </button>
      )}
      {view !== "configure" && (
        <button class="new-audit" type="button" onClick={() => go("configure")}>
          New audit
        </button>
      )}
      <button type="button" onClick={toggleDark}>
        {dark ? "Light" : "Dark"}
      </button>
    </nav>
  );
}

export function App() {
  const [nav, setNav] = useState(readUrlNav);
  const { index, error } = useIndex(nav);
  const { dark, toggleDark } = useDarkMode();
  const { view, repo, run, cell } = nav;
  const navigate = useCallback((next: UrlNavState, replace = false) => {
    const previous = readUrlNav();
    writeUrlNav(next, replace);
    if (replace) return setNav(next);
    transition(
      () => {
        const current = readUrlNav();
        setNav(current);
        if (previous.view !== current.view || previous.run !== current.run || previous.repo !== current.repo)
          window.scrollTo(0, 0);
      },
      previous.cell,
      next.cell,
    );
  }, []);
  useEffect(() => {
    const pop = () => transition(() => setNav(readUrlNav()), cell, readUrlNav().cell);
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, [cell]);
  const runs = index?.runs ?? [];
  const scoped = runs.filter((r) => !repo || r.repo === repo);
  const result =
    view !== "live" || (run && run !== "latest")
      ? scoped.find((r) => run === "latest" || r.runId === run)
      : undefined;
  const openResult = (r: RunListEntry) => navigate({ view: "run", repo: r.repo, run: r.runId, cell: null });
  const openLive = (r: LiveRunRef) => navigate({ view: "live", repo: r.repoSlug, run: r.runId, cell: null });
  const select = useCallback((id: string | null) => navigate({ ...nav, cell: id }), [navigate, nav]);
  useEffect(() => {
    if (view === "run" && result && (!repo || run === "latest"))
      navigate({ ...nav, repo: result.repo, run: result.runId }, true);
  }, [view, repo, run, nav, navigate, result]);
  return (
    <>
      <AuditNav
        nav={nav}
        index={index}
        error={error}
        openLive={openLive}
        navigate={navigate}
        dark={dark}
        toggleDark={toggleDark}
      />
      {(view === "history" || (view === "live" && !run)) && (
        <History nav={nav} index={index} error={error} openLive={openLive} openResult={openResult} />
      )}
      {view === "configure" && (
        <Setup
          runs={runs}
          launch={(r) => {
            if (readUrlNav().view === "configure") openLive(r);
          }}
        />
      )}
      <RunWorkspace key={JSON.stringify([repo, run])}>
        {view === "live" && repo && run && !result && (
          <LiveRunView
            key={`${repo}/${run}`}
            repoSlug={repo}
            runId={run}
            controls={!!index}
            selectedCellId={cell}
            onSelectCell={select}
            onRun={(id) => {
              const current = readUrlNav();
              if (current.view === "live" && current.repo === repo && current.run === run)
                navigate({ ...current, run: id }, true);
            }}
          />
        )}
        {(view === "run" || (view === "live" && result)) &&
          (result ? (
            <ReaderView
              key={`${result.repo}/${result.runId}`}
              runs={runs.filter((r) => r.repo === result.repo)}
              selectedRun={result}
              selectedCellId={cell}
              onSelectCell={select}
              onSelectRun={openResult}
            />
          ) : (
            <p role="status" class="max-w-5xl mx-auto p-4">
              {!index
                ? "Loading results…"
                : run
                  ? `Result unavailable for ${run}. Checking again automatically.`
                  : "No completed audits."}
            </p>
          ))}
      </RunWorkspace>
    </>
  );
}
function History({
  nav,
  index,
  error,
  openLive,
  openResult,
}: {
  nav: UrlNavState;
  index?: RunIndex;
  error: string;
  openLive: (r: LiveRunRef) => void;
  openResult: (r: RunListEntry) => void;
}) {
  const { view } = nav;
  const active = index?.activeRuns ?? [];
  const runs = index?.runs ?? [];
  const entries = (label: string, list: PendingRun[] = []) =>
    list.map((r) => (
      <button type="button" class="audit-row" key={r.streamUrl} onClick={() => openLive(r)}>
        <strong>
          {label} · {r.repoSlug}
        </strong>
        <span>{r.runId}</span>
        <span>
          {r.error || r.phase} {r.lastEventAt && shortDate(r.lastEventAt)}
        </span>
      </button>
    ));
  return (
    <div class="max-w-6xl mx-auto px-4 lg:px-10 text-sm">
      {error && <p role="alert">History unavailable. Retrying. {error}</p>}
      <h1 style={{ viewTransitionName: "hero" }} class="text-3xl font-semibold my-4">
        {view === "history" ? "Audit history" : "Live audits"}
      </h1>
      {entries("Running", active)}
      {entries("Stalled", index?.stalledRuns)}
      {view === "live" && index && !active.length && !index.stalledRuns?.length && (
        <p>No live audits listed.</p>
      )}
      {view === "history" && (
        <>
          {entries("Failed", index?.failedRuns)}
          {runs.map((r) => (
            <button
              type="button"
              class="audit-row"
              key={`${r.repo}/${r.runId}`}
              onClick={() => openResult(r)}
            >
              <strong>
                {r.repo} · {shortDate(r.at)}
              </strong>
              <span>
                {r.runId} · {r.sha.slice(0, 9)}
              </span>
              <span>
                {r.coverage?.incomplete ? "Incomplete · " : ""}
                {r.passing}/{r.counted} passing · {r.scoredScope?.areas.join(", ") || "Scope unavailable"}
              </span>
            </button>
          ))}
          {index && !runs.length && <p>No completed audits.</p>}
        </>
      )}
    </div>
  );
}
