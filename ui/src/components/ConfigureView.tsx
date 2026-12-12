import { useEffect, useState } from "preact/hooks";
import { shouldIncludeBroadByDefault, suitabilityWarnings, supportsBroad } from "../../../src/shared/policy";
import type { DiscoveryPayload, RunListEntry } from "../../../src/shared/types";
import { ModelPicker } from "./ModelPicker";
import { scopeSummary } from "./scope";

interface ConfigureViewProps {
  discovery: DiscoveryPayload;
  latestRepoRun: RunListEntry | null;
  onLaunched: (live: { runId: string; repoSlug: string; streamUrl: string }) => void;
}

function ScopeChips({
  label,
  all,
  selected,
  onToggle,
}: {
  label: string;
  all: string[];
  selected: string[];
  onToggle: (item: string) => void;
}) {
  return (
    <div class="space-y-1.5">
      <div class="section-label">
        {label} ({selected.length}/{all.length})
      </div>
      <div class="flex flex-wrap gap-1.5">
        {all.map((item) => {
          const active = selected.includes(item);
          return (
            <button
              key={item}
              type="button"
              aria-pressed={active}
              onClick={() => onToggle(item)}
              class={`px-3 py-1.5 text-[13px] transition duration-200 active:scale-95 ${
                active
                  ? "bg-live-500 text-[var(--surface)]"
                  : "bg-stone-200/60 text-[var(--fg-muted)] dark:bg-stone-800/60 dark:text-stone-400"
              }`}
            >
              {item}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ScopeSection({
  discovery,
  latestRepoRun,
  scopeSource,
  selectedAreas,
  selectedAngles,
  onPreset,
  onToggleArea,
  onToggleAngle,
}: {
  discovery: DiscoveryPayload;
  latestRepoRun: RunListEntry | null;
  scopeSource: "all" | "last" | "non-a" | "custom";
  selectedAreas: string[];
  selectedAngles: string[];
  onPreset: (source: "all" | "last" | "non-a", areas: string[], angles: string[]) => void;
  onToggleArea: (a: string) => void;
  onToggleAngle: (g: string) => void;
}) {
  const allAreas = discovery.areas ?? [];
  const allAngles = discovery.angles ?? [];
  if (allAreas.length === 0) return null;
  return (
    <details class="space-y-3">
      <summary class="cursor-pointer text-sm font-medium">
        Scope · {selectedAreas.length} of {allAreas.length} {allAreas.length === 1 ? "area" : "areas"}
        {allAngles.length > 0 &&
          ` · ${selectedAngles.length} of ${allAngles.length} ${allAngles.length === 1 ? "angle" : "angles"}`}
        {scopeSource === "last" && " · from last run"}
      </summary>

      <div class="flex flex-wrap items-center gap-1.5 text-xs">
        <button
          type="button"
          onClick={() => onPreset("all", allAreas, allAngles)}
          class="bg-stone-200/70 dark:bg-stone-800 px-2.5 py-0.5 hover:bg-stone-300/70 dark:hover:bg-stone-700"
        >
          All
        </button>
        {latestRepoRun?.scoredScope && latestRepoRun.scoredScope.areas.length > 0 && (
          <button
            type="button"
            onClick={() =>
              onPreset(
                "last",
                latestRepoRun.scoredScope?.areas ?? allAreas,
                latestRepoRun.scoredScope?.angles ?? allAngles,
              )
            }
            class="bg-stone-200/70 dark:bg-stone-800 px-2.5 py-0.5 hover:bg-stone-300/70 dark:hover:bg-stone-700"
          >
            Last run
          </button>
        )}
        {latestRepoRun?.nonAScope && latestRepoRun.nonAScope.areas.length > 0 && (
          <button
            type="button"
            onClick={() =>
              onPreset(
                "non-a",
                latestRepoRun.nonAScope?.areas ?? allAreas,
                latestRepoRun.nonAScope?.angles ?? allAngles,
              )
            }
            class="bg-warn-500/15 text-warn-800 dark:text-warn-200 px-2.5 py-0.5 hover:bg-warn-500/25"
          >
            Areas and angles without a confirmed A
          </button>
        )}
      </div>
      <ScopeChips label="Areas" all={allAreas} selected={selectedAreas} onToggle={onToggleArea} />
      {allAngles.length > 0 && (
        <ScopeChips label="Angles" all={allAngles} selected={selectedAngles} onToggle={onToggleAngle} />
      )}
    </details>
  );
}

function toggleItem(list: string[], item: string): string[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

function computePrefill(discovery: DiscoveryPayload, run: RunListEntry) {
  const ids = new Set(discovery.models.map((m) => m.id));
  const prev = run.models;
  const models =
    prev && (prev.scorerA || prev.scorerB)
      ? {
          a: prev.scorerA && ids.has(prev.scorerA) ? prev.scorerA : null,
          b: prev.scorerB && ids.has(prev.scorerB) ? prev.scorerB : null,
          broad:
            prev.broad && discovery.models.some((m) => m.id === prev.broad && supportsBroad(m))
              ? prev.broad
              : null,
        }
      : null;
  const sc = run.scoredScope;
  const validAreas = sc ? sc.areas.filter((x) => discovery.areas?.includes(x)) : [];
  const validAngles = sc ? sc.angles.filter((x) => discovery.angles?.includes(x)) : [];
  const wasPartial =
    (discovery.areas && validAreas.length > 0 && validAreas.length < discovery.areas.length) ||
    (discovery.angles && validAngles.length > 0 && validAngles.length < discovery.angles.length);
  return { models, partialScope: wasPartial ? { areas: validAreas, angles: validAngles } : null };
}

async function launchAuditRequest(body: Record<string, unknown>) {
  const res = await fetch("/api/runs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as {
    runId?: string;
    repoSlug?: string;
    streamUrl?: string;
    error?: string;
  };
  if (!res.ok || !data.runId || !data.streamUrl || !data.repoSlug) {
    return { ok: false as const, error: data.error ?? "Failed to launch audit" };
  }
  return {
    ok: true as const,
    live: { runId: data.runId, repoSlug: data.repoSlug, streamUrl: data.streamUrl },
  };
}

function ModelSection({
  discovery,
  scorerA,
  scorerB,
  broadModel,
  includeBroad,
  modelsSource,
  editingModels,
  onEditToggle,
  onScorerA,
  onScorerB,
  onBroad,
  warnings,
}: {
  discovery: DiscoveryPayload;
  scorerA: string;
  scorerB: string;
  broadModel: string;
  includeBroad: boolean;
  modelsSource: "last" | "recommended";
  editingModels: boolean;
  onEditToggle: (v: boolean) => void;
  onScorerA: (v: string) => void;
  onScorerB: (v: string) => void;
  onBroad: (v: string) => void;
  warnings: string[];
}) {
  const warningList = warnings.length > 0 && (
    <div class="bg-warn-400/15 text-warn-800 dark:text-warn-200 px-4 py-3 text-xs space-y-1 animate-enter">
      {warnings.map((w) => (
        <div key={w} class="flex gap-2">
          <span aria-hidden="true">⚠</span>
          {w}
        </div>
      ))}
    </div>
  );
  if (!editingModels) {
    return (
      <div class="space-y-2">
        <div class="glass p-5 flex flex-wrap items-center justify-between gap-4">
          <div class="space-y-1 min-w-0">
            <div class="section-label">
              Models · {modelsSource === "last" ? "from last run" : "recommended"}
            </div>
            <div class="flex flex-wrap gap-1.5 pt-1">
              {(
                [
                  ["A", scorerA],
                  ["B", scorerB],
                  ["Broad", includeBroad ? broadModel : ""],
                ] as const
              )
                .filter(([, m]) => m)
                .map(([slot, m], i) => (
                  <span
                    key={slot}
                    style={{ "--i": i }}
                    class="animate-enter inline-flex flex-wrap items-center gap-1.5 bg-live-500/10 text-live-700 dark:text-live-300 pl-1 pr-3 py-1 text-xs font-medium"
                  >
                    <span class="bg-live-500 text-[var(--surface)] px-1.5 py-px text-[10px] font-semibold">
                      {slot}
                    </span>
                    {m}{" "}
                    {discovery.models
                      .filter((x) => x.id === m)
                      .map((x) => (
                        <span key={x.id}>
                          {x.contextWindow.toLocaleString()} context · {x.defaultEffort} effort
                        </span>
                      ))}
                  </span>
                ))}
              {!scorerA && !scorerB && <span class="text-sm">None selected</span>}
            </div>
          </div>
          <button
            type="button"
            onClick={() => onEditToggle(true)}
            class="shrink-0 bg-stone-200/80 dark:bg-stone-800 px-3.5 py-1.5 text-xs hover:bg-stone-300/70 dark:hover:bg-stone-700 transition"
          >
            Change models
          </button>
        </div>
        {warningList}
      </div>
    );
  }
  return (
    <div class="space-y-4 glass p-5 animate-enter">
      <div class="flex items-center justify-between">
        <span class="section-label">Select Models</span>
        <button
          type="button"
          onClick={() => onEditToggle(false)}
          class="bg-stone-200/80 dark:bg-stone-800 px-3 py-1 text-xs hover:bg-stone-300/70 dark:hover:bg-stone-700 transition"
        >
          Done
        </button>
      </div>
      <ModelPicker
        id="model-scorer-a"
        label="Scorer A (Primary · Middle/Top Tier)"
        value={scorerA}
        purpose="scorer"
        providers={discovery.providers}
        recommendedId={discovery.recommended?.scorerA.model.id ?? null}
        onChange={onScorerA}
      />
      <ModelPicker
        id="model-scorer-b"
        label="Scorer B (Cross-Provider · Middle/Top Tier)"
        value={scorerB}
        purpose="scorer"
        providers={discovery.providers}
        recommendedId={discovery.recommended?.scorerB.model.id ?? null}
        onChange={onScorerB}
      />
      {includeBroad && (
        <ModelPicker
          id="model-broad"
          label="Broad Read (Top Tier)"
          value={broadModel}
          purpose="broad"
          providers={discovery.providers.map((p) => ({ ...p, models: p.models.filter(supportsBroad) }))}
          recommendedId={discovery.recommended?.broad?.model.id ?? null}
          onChange={onBroad}
        />
      )}
      {warningList}
    </div>
  );
}

function buildRunPayload(opts: {
  discovery: DiscoveryPayload;
  staticOnly: boolean;
  includeBroad: boolean;
  scorerA: string;
  scorerB: string;
  broadModel: string;
  selectedAreas: string[];
  selectedAngles: string[];
}): Record<string, unknown> {
  const { discovery, staticOnly, includeBroad, scorerA, scorerB, broadModel, selectedAreas, selectedAngles } =
    opts;
  const partialAreas =
    discovery.areas && selectedAreas.length > 0 && selectedAreas.length < discovery.areas.length
      ? selectedAreas
      : undefined;
  const partialAngles =
    discovery.angles && selectedAngles.length > 0 && selectedAngles.length < discovery.angles.length
      ? selectedAngles
      : undefined;
  return {
    staticOnly,
    areas: partialAreas,
    angles: partialAngles,
    scorerA: staticOnly ? undefined : scorerA || undefined,
    scorerB: staticOnly ? undefined : scorerB || undefined,
    broadModel: staticOnly || !includeBroad ? null : broadModel || null,
  };
}

function useConfigureForm(discovery: DiscoveryPayload, latestRepoRun: RunListEntry | null) {
  const [scorerA, setScorerA] = useState(discovery.recommended?.scorerA.model.id ?? "");
  const [scorerB, setScorerB] = useState(discovery.recommended?.scorerB.model.id ?? "");
  const [broadModel, setBroadModel] = useState(discovery.recommended?.broad?.model.id ?? "");
  const [modelsSource, setModelsSource] = useState<"last" | "recommended">("recommended");
  const [editingModels, setEditingModels] = useState(false);
  const [selectedAreas, setSelectedAreas] = useState<string[]>(discovery.areas ?? []);
  const [selectedAngles, setSelectedAngles] = useState<string[]>(discovery.angles ?? []);
  const [scopeSource, setScopeSource] = useState<"all" | "last" | "non-a" | "custom">("all");
  const [prefilledRunId, setPrefilledRunId] = useState<string | null>(null);
  const [includeBroad, setIncludeBroad] = useState(!!broadModel);
  const [broadTouched, setBroadTouched] = useState(false);
  const [staticOnly, setStaticOnly] = useState(false);

  const isPartial = Boolean(
    (discovery.areas && selectedAreas.length > 0 && selectedAreas.length < discovery.areas.length) ||
      (discovery.angles && selectedAngles.length > 0 && selectedAngles.length < discovery.angles.length),
  );

  useEffect(() => {
    if (!broadTouched) setIncludeBroad(!!broadModel && shouldIncludeBroadByDefault(isPartial));
  }, [isPartial, broadTouched, broadModel]);

  useEffect(() => {
    if (!latestRepoRun || prefilledRunId) return;
    setPrefilledRunId(latestRepoRun.runId);
    const { models, partialScope } = computePrefill(discovery, latestRepoRun);
    if (models) {
      setScorerA((cur) => models.a ?? cur);
      setScorerB((cur) => models.b ?? cur);
      setBroadModel((cur) => models.broad ?? cur);
      setModelsSource("last");
    }
    if (partialScope) {
      setSelectedAreas(partialScope.areas.length ? partialScope.areas : (discovery.areas ?? []));
      setSelectedAngles(partialScope.angles.length ? partialScope.angles : (discovery.angles ?? []));
      setScopeSource("last");
    }
  }, [discovery, latestRepoRun, prefilledRunId]);

  return {
    scorerA,
    setScorerA,
    scorerB,
    setScorerB,
    broadModel,
    setBroadModel,
    modelsSource,
    editingModels,
    setEditingModels,
    selectedAreas,
    setSelectedAreas,
    selectedAngles,
    setSelectedAngles,
    scopeSource,
    setScopeSource,
    includeBroad,
    setIncludeBroad,
    setBroadTouched,
    staticOnly,
    setStaticOnly,
    isPartial,
  };
}

function Workload({
  form,
  scope,
  blocked,
}: {
  form: ReturnType<typeof useConfigureForm>;
  scope: ReturnType<typeof scopeSummary>;
  blocked: boolean;
}) {
  const count = scope?.count;
  return (
    <div role="status">
      {form.staticOnly ? "Static" : form.isPartial ? "Targeted" : "Full"} audit ·{" "}
      {count === undefined ? "Scope determined at launch" : `${count} matching criteria`}
      {!!scope?.excluded && <p>{scope.excluded} criteria have no in-scope files and won’t count.</p>}
      {!!scope?.implicit && <p>{scope.implicit} checks omit a mode and default to all files.</p>}
      {blocked && (
        <p>
          {count === 0
            ? "Select an area and angle with matching checks."
            : "Select the required models or use static only."}
        </p>
      )}
    </div>
  );
}
export function ConfigureView({ discovery, latestRepoRun, onLaunched }: ConfigureViewProps) {
  const f = useConfigureForm(discovery, latestRepoRun);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const warnings = f.staticOnly
    ? []
    : suitabilityWarnings(
        discovery.models.find((m) => m.id === f.scorerA),
        discovery.models.find((m) => m.id === f.scorerB),
        f.includeBroad ? discovery.models.find((m) => m.id === f.broadModel) : null,
      );

  const scope = scopeSummary(discovery, f.selectedAreas, f.selectedAngles);
  const blocked =
    scope?.count === 0 || (!f.staticOnly && (!f.scorerA || !f.scorerB || (f.includeBroad && !f.broadModel)));
  const startAudit = async () => {
    if (blocked || launching) return;
    setLaunching(true);
    setError(null);
    try {
      const payload = buildRunPayload({ discovery, ...f });
      const res = await launchAuditRequest(payload);
      if (!res.ok) setError(res.error);
      else onLaunched(res.live);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start audit");
    } finally {
      setLaunching(false);
    }
  };

  return (
    <main class="max-w-xl mx-auto audit-setup">
      <div class="space-y-3 animate-enter">
        <div style={{ viewTransitionName: "eyebrow" }} class="section-label">
          {discovery.repoSlug}
        </div>
        <h1 style={{ viewTransitionName: "hero" }} class="text-4xl font-semibold tracking-[-0.035em]">
          Configure Audit
        </h1>
        <p class="text-sm text-[var(--fg-muted)]">
          Local models · {discovery.models.length} · Installed providers ·{" "}
          {discovery.providers.filter((p) => p.installed).length}
        </p>
      </div>
      <div class="space-y-5 animate-enter" style={{ "--i": 1 }}>
        <label class="flex items-center gap-3 text-sm cursor-pointer">
          <input
            type="checkbox"
            checked={f.staticOnly}
            onChange={(e) => f.setStaticOnly((e.target as HTMLInputElement).checked)}
          />
          <span>Static only (linters and import graph)</span>
        </label>
        {!f.staticOnly && (
          <label class="flex items-center gap-3 text-sm cursor-pointer">
            <input
              type="checkbox"
              disabled={!discovery.models.some(supportsBroad)}
              checked={f.includeBroad}
              onChange={(e) => {
                f.setBroadTouched(true);
                f.setIncludeBroad((e.target as HTMLInputElement).checked);
              }}
            />
            <span>
              Include Broad Read (requires Claude){" "}
              <span class="text-xs text-[var(--fg-muted)]">
                ({f.isPartial ? "recommended off for targeted runs" : "recommended for full runs"})
              </span>
            </span>
          </label>
        )}
        {!f.staticOnly && (
          <ModelSection
            discovery={discovery}
            scorerA={f.scorerA}
            scorerB={f.scorerB}
            broadModel={f.broadModel}
            includeBroad={f.includeBroad}
            modelsSource={f.modelsSource}
            editingModels={f.editingModels}
            onEditToggle={f.setEditingModels}
            onScorerA={f.setScorerA}
            onScorerB={f.setScorerB}
            onBroad={f.setBroadModel}
            warnings={warnings}
          />
        )}
        <ScopeSection
          discovery={discovery}
          latestRepoRun={latestRepoRun}
          scopeSource={f.scopeSource}
          selectedAreas={f.selectedAreas}
          selectedAngles={f.selectedAngles}
          onPreset={(src, a, g) => {
            f.setScopeSource(src);
            f.setSelectedAreas(a.filter((x) => discovery.areas?.includes(x)));
            f.setSelectedAngles(g.filter((x) => discovery.angles?.includes(x)));
          }}
          onToggleArea={(a) => {
            f.setScopeSource("custom");
            f.setSelectedAreas((p) => toggleItem(p, a));
          }}
          onToggleAngle={(g) => {
            f.setScopeSource("custom");
            f.setSelectedAngles((p) => toggleItem(p, g));
          }}
        />
        <Workload form={f} scope={scope} blocked={blocked} />
        {error && <div class="bg-bad-500/10 text-bad-700 dark:text-bad-300 p-4 text-xs">{error}</div>}
      </div>
      <button
        type="button"
        disabled={launching || blocked}
        onClick={() => void startAudit()}
        style={{ "--i": 2 }}
        class="animate-enter group w-full bg-live-600 hover:bg-live-700 text-[var(--surface)] py-5 text-base font-semibold flex items-center justify-center gap-3 active:translate-y-0 active:scale-[0.99] disabled:opacity-60 transition duration-300"
      >
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
          class={`w-4 h-4 fill-current transition-transform duration-300 group-hover:scale-110 ${launching ? "animate-pulse" : ""}`}
        >
          <path d="M4 2.5v11a.5.5 0 0 0 .77.42l8.5-5.5a.5.5 0 0 0 0-.84l-8.5-5.5A.5.5 0 0 0 4 2.5Z" />
        </svg>
        {launching ? "Starting audit…" : "Start Audit"}
      </button>
    </main>
  );
}
