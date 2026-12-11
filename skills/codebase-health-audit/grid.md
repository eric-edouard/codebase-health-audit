# The grid

One brief for the mapper and the scorers. `health.py check` enforces the shape.

## Areas and kinds

An area is a subsystem you would give its own owner. Its scope must fit one scorer's context: split it when it is
too big to read well. Areas follow today's code so scorers can read it; they are never a verdict that today's split
is right (the workspace row grades that). One more area, `workspace`, is the repo-wide row, injected automatically. Kinds (an area can have several): `server`,
`frontend`, `pipeline`, `agent`, `library`, `infra`, `scripts`, `native`. Mark `grows` only for data that grows
forever or hot paths.

## Angles

- **structure**: folders say what the code does (no grab-bag folders); one job per file, each in the folder it
  belongs to, files under the repo's size cap; one naming convention for files, symbols and casing, glossary words.
- **modularity**, only at real seams (2+ callers or a real change axis): dependencies point one way, narrow public
  surfaces, change X without touching Y.
- **reuse**, rule of three or a written one-way rule: one way to do each thing; UI from the design system.
- **scale**, only on `grows` areas: reads and writes stay bounded, indexed and incremental as data grows 20×.
- **gating**: deterministic checks hold the other angles (tests, import and size checks, baselines that only shrink).
  Only here do checks count.
- **simplicity**: no over-engineering, dead legacy fallbacks, hardcoded stale catalogs, interfaces with one implementation, config that never changes, or unused flags.
- **One extra angle per kind**, named after the kind:
  - server: API contracts and validation at the boundary, schema and migration ownership, indexes, errors and
    idempotency, jobs and queues, logs and metrics, auth at the boundary.
  - frontend: design tokens, atomic composable components, one source of truth for state, data fetching and
    caching, navigation, render and bundle cost, copy owned once.
  - pipeline: safe re-runs, incremental work, schema contracts, backfills, reproducible results.
  - agent: prompts versioned, tool schemas defined once, eval gates, cost budgets, model routing.
  - library: public surface, versioning, checks that catch breaking changes.
  - infra: declarative config, matching environments, secrets, rollback.
  - scripts: one way to run things, shared argument parsing, scripts that don't drift.
  - native: threading, power use, calibration knobs.
- **workspace row** (area `workspace`, injected automatically for every repo): separation of concerns (folder structure and layer boundaries), global gating and enforcement (every source root covered by lint, typecheck, build, and tests, enforced via CI or hooks), cross-area single source of truth (zero hand-mirrored types or duplicated rules), and repo-wide simplicity.

## Criteria (mapper)

- 1–6 per cell, only where the angle applies; as many areas and criteria as the codebase needs.
- Id `<area>.<angle>.<slug>`. One question naming one property. Each concern is scored in one cell only.
- `checks`: 3–6 yes/no clauses about a **property**, never today's code or named files (so B is not simply where
  the code is now), each naming the exact thing to check ("does the send path compare the shown text to the sent
  bytes?"), each gating one tier `D|C|B|A` (at least one A and one B). Code computes the letter: walking D, C, B, A,
  a false clause stops one letter below its tier; all true is A. No vague counts ("some", "several", "rare"): name
  the number or the thing. Gating clauses name the check and its coverage.
- `labels` A–E: a few words each, for the report (A best but attainable, B pass, C partly, D mostly missing,
  E absent). Harm is never a letter: scorers report it as a defect; once the other model confirms it, it is a badge.
- At audit start, every scope glob must match a tracked file and every tracked file outside `ignore` must be covered or excluded. Drift refuses with "re-map first".
- Respect documented decisions (`AGENTS.md`, architecture docs, ADRs): a written choice is not a violation.
- Never loosen or reword an anchor so today's code or a ruled design passes: write the owner's ruling in the repo's
  docs instead, and cite it in the map commit.
- `owns` per area: the stores, ledgers and tables only that area may write (each owned by one area). Modularity
  and reuse criteria check writes against it.
- `measured` (optional): when an existing deterministic count captures the property exactly (a repo check that
  prints a number), give its `command` and the max count for A–E (ascending; above E's max is E too). Code runs it and
  grades; scorers skip it. Never for a count that only approximates the property.
- `from` (optional): when a re-map renames, splits or merges criteria, the old ids each new one replaces; its trend
  continues from them (the worst of them). Old ids left out of the map are retired: kept in history, never shown as
  current state.
- `inbox` (optional): pending `{command, why, from}` strings from reviews or validated audit proposals. At re-map, read `health.py inbox <repo>`, place each entry on one clause as a probe or existing measured gate, or drop it with a reason in the map commit. Commit `inbox: []`. Extend the existing clause command instead of adding another.
- `hubs` (optional): globs of shared files many fixes touch (glossary, import rules); they never merge fix batches.

Map file `docs/health/map.json`:

```json
{"repo": "<name>", "scorers": [<from `health.py suggest`>], "exclude": ["<globs of tracked files no area owns>"],
 "hubs": ["docs/glossary.md"], "inbox": [],
 "areas": [{"key": "memory", "kinds": ["server"], "grows": true, "scope": ["apps/server/src/memory/**"],
            "owns": ["corrections ledger"]}],
 "criteria": [{"id": "memory.scale.whole-reads", "area": "memory", "angle": "scale",
               "question": "Do routine reads avoid loading whole history?",
               "labels": {"A": "…", "B": "…", "C": "…", "D": "…", "E": "…"},
               "checks": [{"id": "paged", "grade": "B", "ask": "Does every list endpoint take a limit?"}, …],
               "measured": {"command": "bun scripts/whole-reads.ts --count", "max": {"A": 0, "B": 2, "C": 6, "D": 12, "E": 30}}}]}
```

## Clause tiers (mapper)

- Preferred clause: `{id, grade, ask, measured?: {command, slow?}, probe?: {command}|null}`. One command per clause. Criterion-level count `measured` stays supported.
- Tier 1 `measured` calls an existing repo gate, e.g. `bun run check:<x>`; never restate a rule. Exit 0 means yes. Non-zero with `path:line: message` violations means no; a crash without violations is not assessed. Normal gates finish within 10 s; `slow: true` permits 600 s.
- Tier 2 is optional and curated. Copy probes only from the repo's `docs/health/gates.md` probe rows, an existing gate's documented output command, or a validated inbox proposal. Never invent probes from clause text or source search. Without a curated command, omit it or use `probe: null` for tier 3. The map holds commands; `health.py` never reads `gates.md` or knows a tool.
- Probes print only `path:line:text` candidates and exit 0 including zero hits; non-zero is a tool error. At most 60 lines, within 5 s. Never truncate to fit. Malformed output, excess hits or failure means not assessed, never yes. Zero hits means yes without a scorer.
- Optional map-level `setup` runs once in the snapshot before commands, e.g. `bun install --frozen-lockfile`. Failed setup leaves commands not assessed. Identical commands execute once per run.
- The map supplies the initial fallback pair from the configured `scorers` catalog (the `family` field), with slots `a`/`b` on different providers (unless a named profile sets `allowSameProvider: true`). File coverage is mandatory for every scorer; drop retired `coverage` fields. `suggest` lists every allowed pair, last used first. Before each attended audit, ask the user to pick. Unattended runs use the newest `run.json` pair, falling back to the map. `start --pair name,name` (or `--profile <name>`) stores the pair in `run.json`; every later step uses it. Start never writes to the checkout. Quota never swaps scorers.
- Each scorer checks the other's lone `no` answers. Wheels uses the configured `wheels` rule (by default, the first preferred scorer present in the active pair, or an explicit target, or skipped if disabled).
- Clause hashes include `id`, `grade` and `ask`, never probe/measured metadata. A curated probe change preserves its trend. State properties directly: no "see clause" references or "at least marked" thresholds.

## Scoring (scorers)

- Start no agents or workflows. Read only; write exactly the raw file named in your task. Never open other runs, scoreboards or `map.json`.
- `health.py brief $RUN <area> <slot>` includes stored command results, hits and `scopeFiles`. Never read paths matching `ignore`; follow `focus`. Trace callers before claiming none exist.
- A command-supplied `answer` is final, including `null`. Copy it; never read or judge a measured clause. Answer remaining clauses `true`, `false` or `null`; explain `null` in `why`.
- Every tier-2 hit needs a row with its exact brief `hit` id (probe index plus `path:line`), `clause`, `file`, and `verdict: fine|problem`. Missing, unknown or duplicate hit ids are refused.
- Every criterion containing a tier-3 clause needs a row for each `scopeFiles` file. These rows mean **screened**, never proof of reading. Fine row: `{file, verdict: "fine"}`. Problem row also has `clause` and `text` copied verbatim from that file. Multiple problem rows per file are allowed. Every `false` needs a problem row.
- Answers follow rows: one problem row makes its clause `false`; otherwise `true`, or `null` if not checked. Code derives quotes from rows; write no `files` list or duplicate quotes.
- Judge functions by their own code and signature. When named code is gone, find today's replacement. A written reason never answers a different question.
- Clauses with `carried` are settled known answers: copy their `answer`, without new rows for them. `knownDefects` are previously confirmed and still supported. Changed intact failure quotes go to a checker first; refuted or vanished proof returns to you. Harm on a real code path goes in `defects`; it is a badge only after the other model confirms it.
- Raw: `{"area": "<key>", "grades": [{"id", "checks": {<clause id>: true|false|null}, "rows": [{"file", "verdict", "clause"?, "hit"?, "text"?}], "why", "fix"}], "defects": [{"criterion", "harm", "file", "text"}], "wheels": [...], "conventions": [...]}`. Exactly the brief's ids. `fix` is the smallest repair, empty if all true, or `anchor question` for new product behaviour.
- Run `python3 <the health.py in your task> raw $RUN <area>.<slot>` until `ok`. Raw and merge enforce the same rows and evidence.
- `wheels` (optional, ungraded): homemade plumbing you noticed that a well-known library might do better, each
  `{"what", "category", "paths": ["<files or folders>"]}`. Category examples (anything a well-known library covers
  counts, e.g. parsers for a standard format): agent loops and tool calling, job queues and
  retries, scheduling, routing, forms and validation, state and data fetching, styling and design systems, UI
  component kits, date and time, logging and metrics, auth, file uploads, search, caching, config, CLI parsing.
  Only substantial code (about 200+ lines or several files). Don't research libraries; just flag.
- `conventions` (optional, ungraded): the conventions this area actually follows, each `{"topic", "rule",
  "examples"}`, topics like folder layout, file layout, file naming, symbol naming, errors, tests, config. Describe
  what the code does, not what it should do; the broad read compares them across areas of the same kind.

## Pinning and promotion

- A graph-digest pair may supply the grep pattern for a promotion command; commands never call a graph tool.
- Every run reruns gates and probes. Default after a baseline is `--since last`; `--fresh` forces full scoring of selected cells, and previews never pin or write readings.
- Carry only settled booleans with unchanged commands, hits (file/text), quoted files and live proof. Tier-3 yes also needs unchanged scope files. Null, unruled and command failures never carry. The workspace row is forced when the commit changes.
- Each reading stores scope, clause command/hits, quotes, per-hit verdicts and settled answers. Every grade movement names its cause. A disappeared quote means rescore, never yes.
- `health.py promote $RUN` lists confirmed `no` answers no probe located. The broad read may propose `{criterion, clause, command}` entries; `health.py promote $RUN proposals.json` accepts only commands that locate the confirmed file, omit its filename, and meet probe limits. Rejections name why. Accepted entries go to the mapper inbox, never directly to the repo or a gate.
- Two consecutive runs with every hit confirmed a problem suggest making a gate; three with every hit fine suggest tightening/deleting the probe. Reports show the problem share of each tier. The audit never edits a repo gate or commits a map.

## Checking (checkers)

- Read only. Your claims (one batch of `health.py claims`) are the other model's: every `false` clause your model did
  not also answer `false`, and its defects. Each counts only once you confirm it. Open each quote's file at this commit and decide whether the claim is true there. A clause claim says its
  `ask` is answered `no`: `true` means the answer really is `no`.
- Write `{"answers": [{"claim", "true": true|false|null, "quote": {"file", "text"}}]}` with every claim: `true`
  quotes the code that shows it, `false` quotes the code that disproves it, `null` when you can't tell. Code
  settles each claim from your quote; run the `health.py raw` your task names (`check.<slot>.<n>`) until it prints `ok`.

## Wheels check (one agent, web search)

- Input: `$RUN/wheels-todo.json` (candidates: files, lines, what). Read only; write exactly `$RUN/wheels-checked.json`.
- For each candidate, read its files, then web-search for a widely adopted, maintained library that covers it well;
  never assume one from memory. A few lines never justify a dependency; a choice the repo documents as deliberate
  stays.
- One verdict per candidate: `{"files": <as given>, "lines": <as given>, "verdict": "replace" | "keep", "library",
  "link", "adoption", "lastRelease", "fit", "migration", "linesDeleted", "why"}` (`library` to `linesDeleted` only
  for replace; `linesDeleted` is an integer).
