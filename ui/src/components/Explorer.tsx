import { type ComponentChildren, createContext } from "preact";
import { useContext, useEffect, useRef, useState } from "preact/hooks";
import { GRADES } from "../../../src/core/grades";
import { cellSummary, criterionGrid, groupRows, subject } from "./criterionGrid";
import type { ExecutionJob } from "./executionJobs";

export type Panel = "Explorer" | "Improvements" | "Execution";
function useSelection() {
  const [panel, selectPanel] = useState<Panel>("Explorer");
  const [query, search] = useState("");
  const [angle, filter] = useState("");
  const [grade, choose] = useState("");
  const [hover, inspect] = useState("");
  const [pinned, pin] = useState("");
  const [picked, pick] = useState<string>();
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
    picked,
    pick,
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

function CheckStrip({ items }: { items: Tile[] }) {
  if (!items.some((t) => t.checks.length)) return null;
  return (
    <span class="check-strip" aria-hidden="true">
      {items.flatMap((t) =>
        t.checks.map((c) => (
          <i
            key={JSON.stringify([t.id, c.id])}
            data-check={c.status}
            title={`${subject(t.id)} · ${c.id} · ${c.status}`}
          />
        )),
      )}
    </span>
  );
}

function CriterionPicker({
  items,
  open,
  close,
}: {
  items: Tile[];
  open: GridActions["open"];
  close: () => void;
}) {
  const { inspect, pin } = useWorkspace();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const first = items[0];
  return (
    <dialog ref={dialog} class="criterion-picker" aria-labelledby="picker-title" onClose={close}>
      <div class="flex justify-between items-center">
        <h2 id="picker-title" class="capitalize font-semibold">
          {first?.area} · {first?.angle}
        </h2>
        <button type="button" onClick={() => dialog.current?.close()}>
          Close
        </button>
      </div>
      <p class="text-sm muted">Choose a criterion to open its evidence.</p>
      {items.map((t) => (
        <button
          type="button"
          class="picker-option"
          key={t.id}
          onClick={() => {
            dialog.current?.close();
            close();
            inspect(t.id);
            pin(t.id);
            open(t.id);
          }}
        >
          <span>
            <span class="grade-face" data-letter={t.label}>
              {t.label}
            </span>
            <CheckStrip items={[t]} />
          </span>
          <span>
            <strong>{subject(t.id)}</strong>
            <small>{t.status}</small>
            {t.question && <small>{t.question}</small>}
          </span>
        </button>
      ))}
    </dialog>
  );
}

function Square({
  items,
  dimmed,
  selected,
  inspect,
  activate,
}: {
  items: Tile[];
  dimmed: boolean;
  selected: boolean;
  inspect: GridActions["inspect"];
  activate: (t: Tile) => void;
}) {
  const { primary: t, partial, provisional } = cellSummary(items);
  if (!t) return null;
  const active = ["Scoring", "Static check", "Cross-checking"].includes(t.status);
  const pending = items.some((item) => item !== t && item.provisional);
  return (
    <button
      type="button"
      data-cell={items.length === 1 ? t.id : undefined}
      data-criteria={items.map((item) => item.id).join(" ")}
      data-grade={items.length === 1 ? t.label : undefined}
      disabled={dimmed}
      onKeyDown={moveInGrid}
      aria-label={[
        `${t.area}, ${t.angle}, ${t.label}`,
        partial && "partial",
        ...items.map((item) => `${subject(item.id)}: ${item.status}`),
      ]
        .filter(Boolean)
        .join(", ")}
      aria-current={selected && items.length === 1 ? "true" : undefined}
      aria-haspopup="dialog"
      class={[
        "audit-square",
        provisional && "provisional",
        items.some((item) => item.disputed) && "dispute",
        items.every((item) => item.carried) && "carried",
        dimmed && "dim",
      ]
        .filter(Boolean)
        .join(" ")}
      onMouseEnter={() => inspect(t.id)}
      onFocus={() => inspect(t.id)}
      onClick={() => activate(t)}
    >
      <span
        key={`${t.label}:${provisional}:${active}:${partial}`}
        class={`grade-face ${active || provisional ? "live-shimmer" : "animate-settle"}`}
        data-letter={t.label}
      >
        {t.label}
        {partial && <sup>*</sup>}
        {pending && <sup title="Provisional sibling">~</sup>}
      </span>
      {items.length === 1 && <CheckStrip items={items} />}
    </button>
  );
}

function SiblingPreviews({
  items,
  current,
  inspect,
  dimmed,
}: {
  items: Tile[];
  current?: Tile;
  inspect: GridActions["inspect"];
  dimmed: boolean;
}) {
  const { pin, pinned } = useWorkspace();
  if (items.length < 2) return null;
  return (
    <div class="sibling-targets">
      {items.map((t) => (
        <button
          type="button"
          key={t.id}
          data-cell={t.id}
          data-grade={t.label}
          disabled={dimmed}
          aria-current={current?.id === t.id ? "true" : undefined}
          aria-pressed={pinned === t.id}
          title={`${subject(t.id)} · ${t.status}`}
          aria-label={`Pin ${subject(t.id)} · ${t.status}`}
          onKeyDown={moveInGrid}
          onMouseEnter={() => inspect(t.id)}
          onFocus={() => inspect(t.id)}
          onClick={() => {
            inspect(t.id);
            pin(pinned === t.id ? "" : t.id);
          }}
        >
          {t.checks.length ? <CheckStrip items={[t]} /> : t.label}
        </button>
      ))}
    </div>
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
  const { picked, pick } = useWorkspace();
  const options = picked
    ? rows
        .flatMap((row) => row.cells)
        .find((c) => c.checks?.some((t) => t.id === picked))
        ?.checks?.filter((t) => matches.has(t.id))
    : undefined;
  return (
    <div class="audit-scroll">
      <table class="audit-grid" aria-label="Criteria by area and angle">
        <colgroup>
          <col class="area-column" />
          {angles.map((angle) => (
            <col key={angle} />
          ))}
        </colgroup>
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
          {rows.map(({ area, cells }, row) => {
            return (
              <tr key={area} data-lit={current?.area === area}>
                <th scope="row">{area}</th>
                {cells.map(({ angle, checks }, column) => {
                  if (!checks) return <td key={angle} />;
                  const visible = checks.filter((t) => matches.has(t.id));
                  return (
                    <td key={angle} style={{ "--wave": row + column }} data-lit={current?.angle === angle}>
                      <Square
                        items={visible.length ? visible : checks}
                        selected={current?.area === area && current.angle === angle}
                        dimmed={!visible.length}
                        inspect={inspect}
                        activate={(t) => (visible.length > 1 ? pick(t.id) : open(t.id))}
                      />
                      <SiblingPreviews
                        items={visible.length ? visible : checks}
                        current={current}
                        inspect={inspect}
                        dimmed={!visible.length}
                      />
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      {options?.length ? <CriterionPicker items={options} open={open} close={() => pick(undefined)} /> : null}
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
  const focus = shown[0];
  const peers = shown.filter((t) => t.area === focus?.area && t.angle === focus?.angle);
  const current =
    shown.find((t) => t.id === pinned) ?? shown.find((t) => t.id === hover) ?? cellSummary(peers).primary;
  if (!tiles.length)
    return (
      <p role="status" class="audit-empty">
        Waiting for criteria…
      </p>
    );
  return (
    <section class="explorer" style={{ "--angles": angles.length }}>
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
            {shown.length} of {tiles.length} criteria
          </small>
        </div>
        <p class="grid-note">
          Each cell shows the lowest matching grade. * Some criteria are ungraded. Select a grade for
          evidence. On grouped cells, select the dots to pin a criterion.
        </p>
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
          <span>~ · Provisional sibling</span>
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
