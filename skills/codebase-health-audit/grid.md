# The grid

One brief for the mapper and the scorers. The CLI validates the map schema.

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
- Check scope globs against tracked files and document exclusions.
- Respect documented decisions (`AGENTS.md`, architecture docs, ADRs): a written choice is not a violation.
- Never loosen or reword an anchor so today's code or a ruled design passes: write the owner's ruling in the repo's
  docs instead, and cite it in the map commit.
- `owns` per area: the stores, ledgers and tables only that area may write (each owned by one area). Modularity
  and reuse criteria check writes against it.
- `measured` (optional): when an existing deterministic count captures the property exactly (a repo check that
  prints a number), give its `command` and the max count for A–E (ascending; above E's max is E too). Code runs it and
  grades; scorers skip it. Never for a count that only approximates the property.
- `inbox` (optional): pending `{command, why, from}` strings from reviews or validated audit proposals. At re-map, read the map inbox, place each entry on one clause as a probe or existing measured gate, or drop it with a reason in the map commit. Commit `inbox: []`. Extend the existing clause command instead of adding another.
- `hubs` (optional): globs of shared files many fixes touch (glossary, import rules); they never merge fix batches.

Map file `docs/health/map.json`:

```json
{"repo": "<name>", "exclude": ["<globs of tracked files no area owns>"],
 "hubs": ["docs/glossary.md"], "inbox": [],
 "areas": [{"key": "memory", "kinds": ["server"], "grows": true, "scope": ["apps/server/src/memory/**"],
            "owns": ["corrections ledger"]}],
 "criteria": [{"id": "memory.scale.whole-reads", "area": "memory", "angle": "scale",
               "question": "Do routine reads avoid loading whole history?",
               "labels": {"A": "…", "B": "…", "C": "…", "D": "…", "E": "…"},
               "measured": {"command": "bun scripts/whole-reads.ts --count", "max": {"A": 0, "B": 2, "C": 6, "D": 12, "E": 30}}}]}
```

## Evidence

- A criterion can narrow its area with `scope` globs. Directly importing tests stay in scope unless disabled.
- In a supplied map, `reviewSources: { "include": ["src/**", "test/contract.ts"], "exclude": ["src/**/*.test.ts"] }` replaces the area files for a scored criterion. Name all relevant owners and tests. Each include must match after local exclusions. Missing or repository-excluded inputs block the assignment. No tests are added implicitly. A global check's own `sources` overrides this list.
- Use `mode: "all"` (default) for universal constraints, `"any"` for existence and `"global"` for cross-file decisions. Every failure and every any/global witness needs verbatim source. An unknown chunk prevents universal approval. Global checks require the complete assigned scope in one packet. Oversized scopes remain explicit gaps.
- A checker can confirm a violation, prove compliance or leave a question unresolved. Missing checks can be settled by verified source evidence. Incomplete samples can only establish a counterexample or an existential witness.
- A clause can use `staticRule` or a trusted `measured: {command, slow?}` gate. Use only a gate that decides that exact clause. Identical commands share a result after optional map setup. Exit 0 passes, exit 1 with a path and line violation fails. Other outcomes remain unknown. Timeouts are 10 seconds or 600 for slow gates.
- In a supplied map, `sources` names the complete glob list for one global question. Include all owners, readers and relevant tests. Any missing, excluded or oversized input leaves a gap. Make the question self-contained because siblings can travel separately.
- Use `inventory: {directories, minimum}` only to count named directories with tracked files, including excluded paths. This says nothing about behavior or placement.
- For a stored counter add `measured.verify` with the live gate. A nonzero exit or 60-second timeout withholds the grade. Composite probes use `probe: {commands: [{command, slow: true}, {command}]}`. Reserve `slow` for expensive native work (600 seconds). Components run independently and must not depend on shell sequencing.
- Criterion-level measurement uses numeric output and the grade limits above. Only use CLI `--trusted-probes` after reviewing repository commands. Probe status and up to ten path and line hints aid inspection and never grade a clause. Supplied setup runs before static analysis (120 seconds). Probes share a four-command pool with measurements (60 seconds per probe, longest shared timeout wins). Commands run inside the snapshot, so review repo-authored commands before auditing unfamiliar projects.

## Lean maps

Use `deferred` to park existing criterion IDs, preserving definitions for offline comparison.
The CLI and dashboard omit them from new scoring. Use `plan --include-deferred` to check restoration.
`linkedTests: false` limits test evidence to declared sources. Include relevant external tests explicitly.
Retest witness coverage before changing this setting. A missing test is never evidence of compliance.
