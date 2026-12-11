# Architecture: `codebase-health-audit` v2

## Layer Order (Strict One-Way Dependency Arrow)

```
core  <--  git | discovery | static | graph | llm  <--  engine  <--  cli (and server/ui in PR 2)
```

- **`src/core/`** — Pure domain logic with **zero I/O** (`schemas.ts`, `ladder.ts`, `quotes.ts`, `merge.ts`, `batches.ts`). Zod schemas for every boundary live in `src/core/schemas.ts` (static tool output not yet parsed through them: #4).
- **`src/git/`** — Git worktree snapshots, tracked file listing, diff, binary/vendored exclusion, and 1-click remote commit URL resolution.
- **`src/static/`** — Shared bounded-concurrency subprocess runner (`exec.ts`) and zero-pollution ephemeral static engine (`tools.ts`) normalizing Biome, SwiftLint and Ruff into `<run>/static-dossier.json`.
- **`src/graph/`** — Optional `graphify` digest (`digest.ts`, Tarjan SCC cycles + two-way pairs) and community-based oversized-area splitter (`splitter.ts`, <=350k tokens/chunk).
- **`src/discovery/`** — Local subscription CLI/model auto-discovery (`providers.ts`) and 3-tier capability routing (`tiers.ts`).
- **`src/llm/`** — Force-fed prompt packer (`prompt-packer.ts`). Provider CLI adapters are not built yet (#2).
- **`src/engine/`** — Code-driven pipeline orchestrator (`pipeline.ts`), and append-only `events.jsonl` emitter (`events.ts`). Zero LLM runner.
- **`src/cli/`** — `commander` CLI (`index.ts`) supporting strict exact-match headless mode and run inspection commands.
