import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type { JobLive } from "../../../src/shared/live-progress";

export type Panel = "Explorer" | "Improvements" | "Execution";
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
                    aria-label={`${area}, ${t.angle}, ${subject(t.id)}, ${t.status}`}
                    aria-current={current?.id === t.id ? "true" : undefined}
                    class={[
                      "audit-square",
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
  const [query, search] = useState("");
  const [angle, filter] = useState("");
  const [hover, inspect] = useState("");
  const [pinned, pin] = useState("");
  const needle = query.trim().toLowerCase();
  const shown = tiles.filter(
    (t) =>
      (!angle || angle === t.angle) &&
      [t.id, subject(t.id), t.area, t.question, t.status].join(" ").toLowerCase().includes(needle),
  );
  const current = tiles.find((t) => t.id === pinned) ?? shown.find((t) => t.id === hover) ?? shown[0];
  if (!tiles.length)
    return (
      <p role="status" class="audit-empty">
        Waiting for criteria…
      </p>
    );
  return (
    <section class="explorer">
      <div class="min-w-0">
        <div class="facets">
          <input
            type="search"
            aria-label="Find a criterion"
            placeholder="Find an area or criterion"
            value={query}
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
                aria-pressed={!!pinned}
                onClick={() => {
                  inspect(current.id);
                  pin(pinned ? "" : current.id);
                }}
              >
                {pinned ? "Unpin" : "Pin"}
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

export function Pairs({ jobs, focus }: { jobs: JobLive[]; focus: (key: string) => void }) {
  const groups = groupRows(
    jobs.filter((j) => j.kind === "scorer"),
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
            <strong>{area}</strong>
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

function groupRows<T>(items: T[], key: (item: T) => string) {
  const result = new Map<string, T[]>();
  for (const item of items) {
    const name = key(item);
    const group = result.get(name) ?? [];
    group.push(item);
    result.set(name, group);
  }
  return result;
}
