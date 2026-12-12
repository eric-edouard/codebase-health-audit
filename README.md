# codebase-health-audit

Standalone, framework-agnostic **CLI + local web UI** for auditing any codebase's architecture health: **zero-pollution ephemeral static engine** + **import graph analysis** + **dual-provider force-fed LLM verification** + **copy-pasteable Agent Fix Packets**.

Ships with an optional thin agent skill ([skills/codebase-health-audit/SKILL.md](skills/codebase-health-audit/SKILL.md)) so AI coding agents can launch the UI and wake up automatically via `codebase-health wait`.

## Reading results

Passing counts require evidence through B. The exact letter can still be unknown when A is unresolved. A single-source letter alone cannot certify a pass. Use `--static-only --no-publish` for a local mechanical check. Review supplied map commands before running them. See [coverage limits and validation gates](GAPS.md).

## Features

- **Zero machine or repo pollution:** never installs global packages or modifies the target repo's `package.json`, lockfiles, or `node_modules`. Audits run against a clean detached git worktree snapshot with unified `SIGINT`/`SIGTERM`/`SIGHUP` cleanup. Optional GitHub Markdown history & SVG status badges publish only when opted in via `docs/health/publish.json`, inside a separate temporary worktree on a dedicated branch (default `health-reports`).
- **Static-first:** runs Biome, Fallow (dead code & layer boundaries), Oxlint, SwiftLint, and Ruff in parallel with Zod-validated parsers, plus intra-repo import graph extraction (Tarjan SCC cycles, two-way area pairs, caller blast radius).
- **Code-driven dual-provider verification:** plain Bun/TypeScript drives every stage, force-feeds full source files + related test files + static findings into two opposing-provider scorers (splitting oversized areas into dependency communities sized to the scorers' context windows), shards disputed clauses to cross-checkers, and produces a structured JSON Broad Read.
- **Actionable Agent Fix Packets:** preserves *all* deduplicated `file:line` quotes per clause, groups overlapping failures into 1-PR batches with caller blast radius, and exports copy-pasteable fix packets.
- **Live Preact + Tailwind UI:** local HTTP + SSE server with full URL navigation (`?view=live|run&repo=...&run=...&cell=...`), provisional static grades + colored sub-clause squares, clickable live cells, multi-account model discovery, and run-to-run progression deltas.

## Quick Start

```bash
bun install

# Launch the local live UI and open your default browser (http://127.0.0.1:4173)
bun run src/cli/index.ts ui /path/to/repo

# Probe locally installed CLIs & models
bun run src/cli/index.ts discover

# Run a headless full audit (or target specific areas/angles)
bun run src/cli/index.ts audit /path/to/repo
bun run src/cli/index.ts audit /path/to/repo --areas core --angles scale,security

# Static-only fast check (0 LLM tokens)
bun run src/cli/index.ts audit /path/to/repo --static-only

# Check a supplied map against HEAD without scoring, publishing or changing audit history.
# Review setup and measurement commands first. Keep embedded source files private.
bun run src/cli/index.ts plan /path/to/repo --out /private/path --tokens 150000

# Wait for the next UI/background run to finish and print its JSON report paths
bun run src/cli/index.ts wait /path/to/repo
```

## Live audits

Scoring and checking start every ready call per provider. Throttling, timeouts, host pressure or a live limit slow new calls. Existing calls finish. Use `bun run src/cli/index.ts status /path/to/repo --json` for provider limits and last activity. A stalled run has been quiet for 15 minutes. Check the worker before retrying.

The UI command builds before serving. To update a running server, run `bun run ui:build` in its checkout and refresh the same URL once. Keep the process running, especially for dashboard launches. Old workers keep their original scheduling and event capabilities. See the [live API and upgrade fixture](docs/architecture.md#live-audit-contract).

## Development & Self-Audit

```bash
bun run check       # Biome lint + tsc + Fallow dead-code/boundaries/dupes + Bun tests
bun run ui:build    # Build Preact + Tailwind UI bundle
```

Architecture & layer rules live in [docs/architecture.md](docs/architecture.md) and [docs/health/map.json](docs/health/map.json).
