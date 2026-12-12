import { type ComponentChildren, createContext } from "preact";
import { useContext, useState } from "preact/hooks";
import { GRADES } from "../../../src/core/grades";
import type { ExecutionJob } from "./executionJobs";

export type Panel = "Explorer" | "Improvements" | "Execution";
function useSelection() {
  const [panel, selectPanel] = useState<Panel>("Explorer");
  const [query, search] = useState("");
  const [angle, filter] = useState("");
  const [grade, choose] = useState("");
  const [hover, inspect] = useState("");
  const [pinned, pin] = useState("");
  const [job, pickJob] = useState("");
  const [queue, setQueue] = useState("All");
  return {
    panel,
    selectPanel,
    query,
    search,
    angle,
    filter,
    grade,
    choose,
    hover,
    inspect,
    pinned,
    pin,
    job,
    pickJob,
    queue,
    setQueue,
  };
}
const Selection = createContext<ReturnType<typeof useSelection> | null>(null);
export function RunWorkspace({ children }: { children: ComponentChildren }) {
  return <Selection.Provider value={useSelection()}>{children}</Selection.Provider>;
}
export function useWorkspace() {
  const local = useSelection();
  return useContext(Selection) ?? local;
}

export function Panels({ panel, select }: { panel: Panel; select: (p: Panel) => void }) {
  return (
    <nav class="panel-nav" aria-label="Run views">
      {(["Explorer", "Improvements", "Execution"] as const).map((name) => (
        <button type="button" key={name} aria-pressed={panel === name} onClick={() => select(name)}>
          {name}
        </button>
      ))}
    </nav>
  );
}

interface Tile {
  id: string;
  area: string;
  angle: string;
  question: string;
  label: string;
  status: string;
  provisional?: boolean;
  disputed?: boolean;
  carried?: boolean;
  preview: ComponentChildren;
}

function subject(id: string) {
  const name = id.split(".").at(-1) ?? id;
  return name.replaceAll("-", " ");
}

function Grid({
  tiles,
  current,
  matches,
  inspect,
  open,
}: {
  tiles: Tile[];
  current?: Tile;
  matches: Set<string>;
  inspect: (id: string) => void;
  open: (id: string) => void;
}) {
  const areas = groupRows(tiles, (t) => t.area);
  const rows = Array.from(areas, ([area, items]) => ({
    area,
    items: items.sort((a, b) => a.angle.localeCompare(b.angle) || a.id.localeCompare(b.id)),
  }));
  const column = rows.find((r) => r.area === current?.area)?.items.findIndex((t) => t.id === current?.id);
  return (
    <div class="audit-scroll">
      <table class="audit-grid" aria-label="Criteria by area, sorted by angle and name">
        <tbody>
          {rows.map(({ area, items }) => (
            <tr key={area} data-lit={current?.area === area}>
              <th scope="row">{area}</th>
              {items.map((t, i) => (
                <td key={t.id} data-lit={i === column}>
                  <button
                    type="button"
                    key={t.id}
                    data-cell={t.id}
                    data-grade={t.label}
                    data-letter={t.label}
                    disabled={!matches.has(t.id)}
                    onKeyDown={(e) => {
                      const direction = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[e.key];
                      if (!direction) return;
                      e.preventDefault();
                      const vertical = e.key === "ArrowUp" || e.key === "ArrowDown";
                      const buttons = Array.from(
                        e.currentTarget.closest("table")?.querySelectorAll<HTMLButtonElement>("button") ?? [],
                      ).filter((b) => !b.disabled);
                      const route = vertical
                        ? buttons.filter((b) => (b.parentElement as HTMLTableCellElement).cellIndex === i + 1)
                        : buttons;
                      route[route.indexOf(e.currentTarget) + direction]?.focus();
                    }}
                    aria-label={`${area}, ${t.angle}, ${subject(t.id)}, ${t.status}`}
                    aria-current={current?.id === t.id ? "true" : undefined}
                    class={[
                      "audit-square",
                      t.provisional || ["Scoring", "Static check", "Cross-checking"].includes(t.status)
                        ? "live-shimmer"
                        : /^[A-E?]$/.test(t.label) && "animate-settle",
                      t.provisional && "provisional",
                      t.disputed && "dispute",
                      t.carried && "carried",
                      !matches.has(t.id) && "dim",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    onMouseEnter={() => inspect(t.id)}
                    onFocus={() => inspect(t.id)}
                    onClick={() => open(t.id)}
                  >
                    {t.label}
                  </button>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Explorer({ tiles, open }: { tiles: Tile[]; open: (id: string) => void }) {
  const { query, search, angle, filter, hover, inspect, pinned, pin, grade, choose } = useWorkspace();
  const distribution = groupRows(
    tiles.filter((t) => !t.provisional),
    (t) => t.label,
  );
  const needle = query.trim().toLowerCase();
  const shown = tiles.filter(
    (t) =>
      (!grade || (!t.provisional && grade === t.label)) &&
      (!angle || angle === t.angle) &&
      [t.id, subject(t.id), t.area, t.question, t.status].join(" ").toLowerCase().includes(needle),
  );
  const current = shown.find((t) => t.id === pinned) ?? shown.find((t) => t.id === hover) ?? shown[0];
  if (!tiles.length)
    return (
      <p role="status" class="audit-empty">
        Waiting for criteria…
      </p>
    );
  return (
    <section class="explorer">
      <div class="min-w-0">
        <section class="distribution" aria-label="Settled grades">
          {[...GRADES, "?"].map((g) => {
            const count = distribution.get(g)?.length ?? 0;
            return (
              <button
                key={g}
                type="button"
                aria-pressed={grade === g}
                disabled={!count && grade !== g}
                onClick={() => choose(grade === g ? "" : g)}
              >
                <span class="audit-square" data-letter={g}>
                  {g}
                </span>
                {count}
                <i style={{ width: `${(count / tiles.length) * 100}%` }} />
              </button>
            );
          })}
        </section>
        <div class="facets">
          <input
            type="search"
            aria-label="Find a criterion"
            placeholder="Find an area or criterion"
            value={query}
            onKeyDown={(e) => {
              if (e.key === "Enter" && shown[0]) {
                pin(shown[0].id);
                open(shown[0].id);
              }
            }}
            onInput={(e) => search(e.currentTarget.value)}
          />
          <select aria-label="Filter by angle" value={angle} onChange={(e) => filter(e.currentTarget.value)}>
            <option value="">All angles</option>
            {[...new Set(tiles.map((t) => t.angle))].map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => {
              choose("");
              search("");
              filter("");
              pin("");
              inspect("");
            }}
          >
            Reset
          </button>
          <small role="status">
            {shown.length} of {tiles.length}
          </small>
        </div>
        <Grid
          tiles={tiles}
          matches={new Set(shown.map((t) => t.id))}
          current={current}
          inspect={inspect}
          open={open}
        />
        <div class="audit-key">
          <span>A B · Pass</span>
          <span>C D E · Below B</span>
          <span>? · Ungraded</span>
          <span>Dashed · Provisional</span>
          <span>Corner · Disagreement</span>
          <span>! · Execution failed</span>
          <span>Faded · Carried or filtered</span>
        </div>
      </div>
      <aside class="inspect">
        {current ? (
          <>
            <div class="flex items-center justify-between gap-2">
              <strong>{subject(current.id)}</strong>
              <button
                type="button"
                aria-pressed={current.id === pinned}
                onClick={() => {
                  inspect(current.id);
                  pin(current.id === pinned ? "" : current.id);
                }}
              >
                {current.id === pinned ? "Unpin" : "Pin"}
              </button>
            </div>
            <p class="text-sm muted">{current.status}</p>
            {current.preview}
            <button class="inspect-open" type="button" onClick={() => open(current.id)}>
              Open evidence
            </button>
          </>
        ) : (
          <p>No matching criteria. Clear the search or reset filters.</p>
        )}
      </aside>
    </section>
  );
}

export function Pairs({
  jobs,
  focus,
  preview,
  selected,
}: {
  jobs: ExecutionJob[];
  focus: (key: string) => void;
  preview: (key: string) => void;
  selected?: string;
}) {
  const groups = groupRows(
    jobs
      .filter((j) => j.kind === "scorer")
      .sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true })),
    (j) => j.area ?? "Other",
  );
  if (!groups.size) return <p class="muted">No scorer calls recorded.</p>;
  return (
    <section class="pair-map">
      <h2>Scorer pairs</h2>
      <p class="muted text-sm">Top row A · Bottom row B · Select a call for details</p>
      {Array.from(groups, ([area, list]) => {
        const pairs = groupRows(list, (j) => j.key.replace(/:[ab]$/, ""));
        return (
          <div key={area} class="pair-row">
            <strong>
              {area} · {list.filter((j) => j.status === "done" || j.status === "failed").length}/{list.length}
            </strong>
            {Array.from(pairs, ([id, pair]) => (
              <div key={id}>
                {(["a", "b"] as const).map((slot) => {
                  const job = pair.find((j) => (j.slot ?? j.key.split(":").at(-1)) === slot);
                  if (!job) return <span key={slot} />;
                  const label = `${job.key} · ${job.model} · ${job.status}`;
                  return (
                    <button
                      type="button"
                      key={slot}
                      aria-pressed={selected === job.key}
                      onMouseEnter={() => preview(job.key)}
                      onFocus={() => preview(job.key)}
                      title={label}
                      aria-label={label}
                      data-status={job.status}
                      onClick={() => focus(job.key)}
                    >
                      {job.status === "failed" ? "!" : ""}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        );
      })}
    </section>
  );
}

export function groupRows<T>(items: T[], key: (item: T) => string) {
  const result = new Map<string, T[]>();
  for (const item of items) {
    const name = key(item);
    const group = result.get(name) ?? [];
    group.push(item);
    result.set(name, group);
  }
  return result;
}
