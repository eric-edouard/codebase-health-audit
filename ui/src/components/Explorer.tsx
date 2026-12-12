import { type ComponentChildren, createContext } from "preact";
import { useContext, useState } from "preact/hooks";
import { GRADES } from "../../../src/core/grades";
import { criterionGrid, groupRows } from "./criterionGrid";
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
  checks: readonly { id: string; status: string }[];
  provisional?: boolean;
  disputed?: boolean;
  carried?: boolean;
  preview: ComponentChildren;
}

function subject(id: string) {
  const name = id.split(".").at(-1) ?? id;
  return name.replaceAll("-", " ");
}

function moveInGrid(e: KeyboardEvent & { currentTarget: HTMLButtonElement }) {
  const direction = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[e.key];
  if (!direction) return;
  e.preventDefault();
  const button = e.currentTarget;
  const cell = button.closest("td");
  const row = button.closest("tr");
  if (!cell || !row) return;
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    const buttons = Array.from(row.querySelectorAll("button")).filter((b) => !b.disabled);
    buttons[buttons.indexOf(button) + direction]?.focus();
    return;
  }
  const rows = button.closest("table")?.rows;
  if (!rows) return;
  for (let i = row.rowIndex + direction; rows[i]; i += direction) {
    const target = rows[i]?.cells[cell.cellIndex]?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    if (target) {
      target.focus();
      return;
    }
  }
}

interface GridActions {
  inspect: (id: string) => void;
  open: (id: string) => void;
}

function Square({
  t,
  dimmed,
  selected,
  inspect,
  open,
}: GridActions & { t: Tile; dimmed: boolean; selected: boolean }) {
  return (
    <button
      type="button"
      data-cell={t.id}
      data-grade={t.label}
      disabled={dimmed}
      onKeyDown={moveInGrid}
      aria-label={[
        `${t.area}, ${t.angle}, ${subject(t.id)}, ${t.status}`,
        ...t.checks.map((c) => `${c.id} ${c.status}`),
      ].join(", ")}
      aria-current={selected ? "true" : undefined}
      class={[
        "audit-square",
        t.provisional || ["Scoring", "Static check", "Cross-checking"].includes(t.status)
          ? "live-shimmer"
          : /^[A-E?]$/.test(t.label) && "animate-settle",
        t.provisional && "provisional",
        t.disputed && "dispute",
        t.carried && "carried",
        dimmed && "dim",
      ]
        .filter(Boolean)
        .join(" ")}
      onMouseEnter={() => inspect(t.id)}
      onFocus={() => inspect(t.id)}
      onClick={() => open(t.id)}
    >
      <span class="grade-face" data-letter={t.label}>
        {t.label}
      </span>
      {t.checks.length > 0 && (
        <span class="check-strip" aria-hidden="true">
          {t.checks.map((c) => (
            <i key={c.id} data-check={c.status} title={`${c.id} · ${c.status}`} />
          ))}
        </span>
      )}
    </button>
  );
}

function Grid({
  rows,
  angles,
  current,
  matches,
  inspect,
  open,
}: GridActions &
  ReturnType<typeof criterionGrid<Tile>> & {
    current?: Tile;
    matches: Set<string>;
  }) {
  return (
    <div class="audit-scroll">
      <table class="audit-grid" aria-label="Criteria by area and angle">
        <thead>
          <tr>
            <th scope="col">Area</th>
            {angles.map((angle) => (
              <th key={angle} scope="col" data-lit={current?.angle === angle}>
                <span>{angle}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ area, cells }) => {
            return (
              <tr key={area} data-lit={current?.area === area}>
                <th scope="row">{area}</th>
                {cells.map(({ angle, checks }) => {
                  if (!checks) return <td key={angle} />;
                  return (
                    <td key={angle} data-lit={current?.angle === angle}>
                      <div
                        class="criterion-group"
                        style={{ "--columns": checks.length === 4 ? 2 : Math.min(3, checks.length) }}
                      >
                        {checks.map((t) => (
                          <Square
                            key={t.id}
                            t={t}
                            selected={current?.id === t.id}
                            dimmed={!matches.has(t.id)}
                            inspect={inspect}
                            open={open}
                          />
                        ))}
                      </div>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function Explorer({ tiles, open }: { tiles: Tile[]; open: (id: string) => void }) {
  const { query, search, angle, filter, hover, inspect, pinned, pin, grade, choose } = useWorkspace();
  const { angles, rows } = criterionGrid(tiles);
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
                <span class="grade-face" data-letter={g}>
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
            {angles.map((a) => (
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
          rows={rows}
          angles={angles}
          matches={new Set(shown.map((t) => t.id))}
          current={current}
          inspect={inspect}
          open={open}
        />
        <div class="audit-key">
          <span class="check-key">
            Checks <i data-check="pass" /> Pass <i data-check="fail" /> Fail <i data-check="unscored" /> Open{" "}
            {tiles.some((t) => t.checks.some((c) => c.status === "running" || c.status === "disputed")) && (
              <>
                <i data-check="running" /> Running <i data-check="disputed" /> Disputed
              </>
            )}
          </span>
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
