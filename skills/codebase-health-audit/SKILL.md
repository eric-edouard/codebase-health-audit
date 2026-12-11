---
name: codebase-health-audit
description: "Grade a codebase's architecture health (structure, modularity, reuse, scale, gating, simplicity, per-kind angles) on a fixed per-repo grid of yes/no checks, A to E, scored by two models on two providers and settled by quotes from the code, plus a web-searched list of homemade plumbing a standard library does better. Use for an architecture audit, \"codebase health\", or a health check of any repo."
---

# codebase-health-audit

`H` = the folder holding this SKILL.md. The grid and its rules: `$H/grid.md`. Plain code: `$H/health.py`. Model and runtime configuration: `$H/config.example.json` (pass `--config <path>`, set `HEALTH_CONFIG`, or place `~/.config/codebase-health-audit/config.json`).

## Calling it (any thread)

Read `health.py suggest <repo> <start options>` first to get the configured orchestrator target, available scorer pairs, and optional quota status. For an existing map (unless asked to re-map), show the `pairs` lines and ask which pair to use (last used first); pass the answer as `--pair name,name` to `health.py start <repo> [bucket] <start options>` before delegating. With no user available, omit `--pair`: start uses the newest `run.json` pair, falling back to the map. Named presets from `config.json` can be passed with `--profile <name>` instead of `--pair`. Never change the checkout.

- `nothing changed; 0 tokens`: relay it and stop, with no delegate.
- Exit 1: relay the refusal and stop.
- A run path: `health.py suggest <repo> --run <run path> <start options> [--broad yes|no]`, then delegate (`role: "research"`) with its exact `orchestrator` target/task and your thread id filled in.
- No map, or asked to re-map: use `suggest` directly. End your turn and relay its one report.
- Broad is off for incremental runs unless explicitly `yes`; cold/full runs keep the broad pass, restricted runs do not.

Start options (`health.py start`, any mix; chosen cells get fresh readings, the rest keep their latest):
- `--config <path>`: JSON config file overriding models, `runsDir`, `profiles`, and optional `quotaCommand`.
- `--only s,..`: only these, where `s` is an area, an angle across areas, or a cell `area.angle`.
- `--skip s,..`: never these (e.g. an area being rebuilt). `--ignore glob,..`: paths scorers never read.
- `--paths glob,..`: force in the areas holding these files; scorers focus there.
- `--since last` (default after a baseline): rerun commands, carry settled unchanged clauses, and force the repo row when the commit changes. A sha limits areas to files changed since it.
- `--fresh`: rescore every selected clause; no pinning. Same commit/map with settled unchanged results returns `nothing changed; 0 tokens`.
- `--ref <branch|sha>`: a preview of a committed branch (its own map, flagged when it differs from main's): same report, never in the history. Without it, every run scores a fresh snapshot of the default branch.
- `--pair name,name`: pick two scorers from different providers in `config.json`.
- `--profile <name>`: use a named profile from `config.json` (can override scorers, runner, orchestrator, `skipWheels`, and `allowSameProvider`). Do not combine with `--pair`.
- `--force`: start although another run of the repo (or preview of that ref) is under way. Only on the owner's word.

Latest state, any time: `health.py state <repo slug> [s,..]` (latest grade per criterion with its date, run, commit and models; readings are appended, never rewritten) and `health.py runs <repo slug>`.

## Orchestrator (`orchestrator.broad` when `broad: yes`, `orchestrator.incremental` when `broad: no`)

You are the orchestrator. Do not hand this section to another model. Scoring and checking leave this thread only through visible delegated child threads. Fixed sequence; report back once to the caller (under 10 lines, including the report's path). When running on the incremental orchestrator (`broad: no`): step 1 means stop and report that mapping needs a `broad: yes` run; skip step 4; the report adds `<n> of <total> areas rescored, no broad read (say broad: yes for one)`. Start refuses map drift with "re-map first"; a `broad: yes` re-map resolves it.

1. **No `docs/health/map.json` on the default branch, or a re-map: map.** Read `$H/grid.md`, the repo's `AGENTS.md` and architecture docs, and the tree. In a throwaway worktree off `origin/<default>`, write the map (`scorers` from `health.py suggest`; curated gates/probes from `docs/health/gates.md` or validated inbox entries), run `health.py check <worktree>` until `map ok` (then, if `graphify` is on PATH, `python3 $H/graph_digest.py <repo> <sha> <draft map> <tmp>/graph.json`: fix scopes where a two-way pair's examples share a folder, or explain it in the map commit), commit only that file, push to the default branch, remove the worktree, report, stop. Before mapping, run `health.py inbox <repo>`; place every entry as a clause probe/existing measured gate or record a drop reason in the map commit, then empty `inbox`. Re-maps (unclear anchors, a missing criterion, `drift`, a re-split) go the same way; renamed, split or merged criteria list the old ids in `from`.
2. **Preflight:** if the task supplies an already-started run, use it. Otherwise show `health.py suggest <repo> <start options>` pair estimates and ask the user (last used first); pass the selected `--pair name,name` (or `--profile <name>`) to `RUN=$(python3 $H/health.py start <repo> [bucket] <start options>)`. Unattended: omit `--pair` to use the newest run pair, then the map. Exit 1 (a run under way, no map, map drift, not enough quota): report its message and stop; nothing started. `nothing changed; 0 tokens`: relay and stop.
3. **Score, rule, merge and check wheels, through one cheap runner** (so you wake once): delegate (`role: "general"`) with exactly `health.py tasks $RUN` `runner`. Then end your turn. Do not call `next` here, and do not start the scorers yourself. Its `done` line wakes you.
4. **Broad read:** read `$RUN/scoreboard.json`, `health.py wheels $RUN` and `health.py conventions $RUN` (if `graphify` is on PATH, also `python3 $H/graph_digest.py <repo> <sha> docs/health/map.json $RUN/graph.json > $RUN/graph-digest.txt`: each pair or cycle is a pointer; open its example files, and only what the code confirms enters `broad.md` as separation evidence with a quote or a Folder-tree move), write `$RUN/broad.md`: gaps no single cell sees, themes across areas, conventions that differ between areas of the same kind (which one should win, and where the others live), the 3 moves that would lift the most grades (a library swap or a re-split counts), missing criteria for the map. Today's split is not a given: when concerns are cut wrong, propose the target areas (split, merge, move, and why), and where the `drift` files belong. Write its opening `## Folder tree` section: one-line verdict, `sound` or `needs moves`, with the reason. Propose only obviously right folds, merges, renames or flattening that make the tree clearly simpler to read; each move gets one line, `from → to`, and why. Skip marginal moves. Add a short before/after tree of only the folders that move. Never change a grade. Run `health.py promote $RUN`; for each finding, write a locating command or judgment-only to `$RUN/promotion.json` (entries `{criterion, clause, command}`; judgment-only uses `command: null` and `why`). Validate with `health.py promote $RUN $RUN/promotion.json`. It proposes inbox entries for the next mapper, never commits. With broad off, promotion waits for a broad pass.
5. `health.py render $RUN`, then report: the report path and the done line.

## Runner (`runner` from config)

You are the fan-out runner. Do not hand this section to another model. On every wake, run `python3 $H/health.py next $RUN <keys>`, with the key of each delegate that just finished (the `[key]` its task starts with; none the first time), and start exactly what it prints, all at once (async, using each entry's exact `role`, `target` and `task`). Then end your turn (`[]`: nothing to start, wait). When it prints `done: ...`, reply with that one line. Never read or judge files yourself, and never score or check a cell in this thread. No waits, sleeps or polling.

## Rules

- The graph digest is optional evidence for the mapper and broad read only: never a grade, never shown to scorers; `not judged` languages and areas say nothing, never "clean".
- Scorers see earlier runs only through carried clause answers and `knownDefects` in their brief; runs live in `runsDir` (outside the repo), and only `health.py` compares them, per criterion (a reworded criterion starts fresh).
- Disputes are settled by proof, not by either scorer: a false clause needs a quote found in the code, and a false only one model gave counts only once the other model's checker confirms it (refuted: true; unruled: unknown). Harm never changes a letter: a confirmed defect is a badge, listed first in the report. `health.py compare <runA> <runB>` measures repeatability.
- The map supplies the initial fallback pair from the configured `scorers` catalog on two different providers (unless a profile sets `allowSameProvider: true`); file coverage is mandatory for every scorer. `suggest` lists all valid pairs; attended audits ask the user. The newest run remembers the last choice, falling back to the map; `run.json` owns every subsequent delegate target. Missing quota refuses start, never swaps models.
- Drop retired per-scorer `coverage` fields before running.
- Clause gates run without a scorer. Curated probes need a row per hit. Every scored criterion with a tier-3 clause requires screening rows for all scope files. Command failure is not assessed; optional map `setup` runs once before commands.
- All scorers start at once.
- One run at a time: a run you did not start is never stray. Never run the steps by hand (no headless scorers, no own merge or report); when `start` refuses, report it and stop.
- Grades are readings, not targets: the goal is the done line (all counted criteria at B). A is never a work order, and `anchor question` fixes go to the owner, not to builders.
