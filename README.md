# codebase-health-audit

Framework-agnostic architecture health auditor for any codebase: **zero-pollution ephemeral static engine** + **import graph analysis** + **dual-provider force-fed LLM verification** + **live Preact/Tailwind UI**.

## Why v2?

- **Zero machine or repo pollution:** never installs global packages or modifies the target repo's `package.json`, lockfiles, or `node_modules`. Audits run against a clean detached git worktree snapshot (cleaned up even on `SIGINT`).
- **Static-first:** runs Biome, Fallow (dead code & layer boundaries), Oxlint, SwiftLint, and Ruff in parallel, validated through strict Zod schemas, plus intra-repo import graph extraction (Tarjan SCC cycles, two-way area pairs, caller blast radius).
- **Code-driven orchestration:** no slow LLM runner; plain Bun/TypeScript drives every stage, force-feeds full source files + static findings into dual-provider scorers (splitting oversized areas into `<=350k`-token dependency communities), shards disputed clauses to cross-checkers, and runs a final Broad Read.
- **Actionable Agent Fix Packets:** preserves *all* violating `file:line` quotes per clause, groups overlapping failures into 1-PR batches with caller blast radius, and exports copy-pasteable fix packets.
- **Minimal live UI:** local HTTP + SSE server streaming discovery, static linters, scorer/checker activity, live cell states, run-to-run progression deltas with 1-click commit links, and click-to-inspect modals.

## Quick Start

```bash
bun install
bun run ui:build

# Probe locally installed CLIs & models
bun run src/cli/index.ts discover

# Run a static-only audit (0 LLM tokens)
bun run src/cli/index.ts audit . --static-only

# Run a full dual-provider audit
bun run src/cli/index.ts audit /path/to/repo

# Launch the local live UI (http://127.0.0.1:4173)
bun run src/cli/index.ts ui /path/to/repo
```

## Development & Self-Audit

```bash
bun run check       # Biome lint + tsc + Fallow dead-code/boundaries/dupes + Bun tests
bun run ui:build    # Build Preact + Tailwind UI bundle
```

Architecture & layer rules live in [docs/architecture.md](docs/architecture.md) and [docs/health/map.json](docs/health/map.json).
