# Architecture: `codebase-health-audit` v2

## Layer Order (Strict One-Way Dependency Arrow)

```
core  <--  git | discovery | static | graph | llm  <--  engine  <--  cli (and server/ui in PR 2)
```

- **`src/core/`** — Pure domain logic with **zero I/O** (`schemas.ts`, `ladder.ts`, `quotes.ts`, `merge.ts`, `pinning.ts`, `batches.ts`, `fix-packets.ts`). Every external payload (config, map, static tool JSON, LLM raw JSON, SSE events, `readings.jsonl`) is validated through Zod in `src/core/schemas.ts`.
- **`src/git/`** — Git worktree snapshots, tracked file listing, diff, binary/vendored exclusion, and 1-click remote commit URL resolution.
- **`src/static/`** — Shared bounded-concurrency subprocess runner (`exec.ts`) and zero-pollution ephemeral static engine (`tools.ts`) normalizing Fallow, Biome, Oxlint, ast-grep, Qlty, SwiftLint, Periphery, and Ruff into `<run>/static-dossier.json`.
- **`src/graph/`** — Optional `graphify` digest (`digest.ts`, Tarjan SCC cycles + two-way pairs) and community-based oversized-area splitter (`splitter.ts`, <=350k tokens/chunk).
- **`src/discovery/`** — Local subscription CLI/model auto-discovery (`providers.ts`) and 3-tier capability routing (`tiers.ts`).
- **`src/llm/`** — Force-fed prompt packer (`prompt-packer.ts`) and provider CLI adapters (`adapters.ts`).
- **`src/engine/`** — Code-driven pipeline orchestrator (`pipeline.ts`), append-only `events.jsonl` emitter, and `readings.jsonl` store (`store.ts`). Zero LLM runner.
- **`src/cli/`** — `commander` CLI (`index.ts`) supporting strict exact-match headless mode and run inspection commands.
