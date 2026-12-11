# Architecture: `codebase-health-audit` v2

## Layer Order (Strict One-Way Dependency Arrow)

```
core  <--  git | discovery | static | graph | llm  <--  engine  <--  cli | server  <--  ui (HTTP/SSE only)
```

- **`src/shared/`** — Pure browser-safe TypeScript contracts (`types.ts`) and shared policy helpers (`policy.ts`: `suitabilityWarnings`, `clauseStateOf`, `defaultIncludeBroad`) imported by CLI, server, engine, and UI with zero runtime bloat.
- **`skills/`** — Thin agent skill (`skills/codebase-health-audit/SKILL.md`) and rubric reference (`grid.md`) teaching coding agents how to run the standalone CLI/UI and iterate on Fix Packets.
- **`src/core/`** — Pure domain logic with **zero I/O** (`grades.ts` [zero-zod grade scale shared with UI], `lineage-schema.ts`, `lineage.ts` [compounding issue/risk lineage & invalidation], `schemas.ts`, `scoreboard-schema.ts`, `broad-schema.ts`, `events-schema.ts`, `ladder.ts`, `quotes.ts`, `merge.ts`, `batches.ts`). Zod schemas for every boundary live in `src/core/`.
- **`src/git/`** — Git worktree snapshots, tracked file listing, diff, binary/vendored exclusion, and 1-click remote commit URL resolution.
- **`src/static/`** — Shared bounded-concurrency subprocess runner (`exec.ts`), zero-pollution ephemeral static engine (`tools.ts`: Biome, Fallow dead-code & dupes, Oxlint, SwiftLint, Ruff), and built-in deterministic workspace checks (`workspace.ts`: `gating-coverage`, `gating-enforcement`, cross-root `duplicate-type` scanning) normalized into `<run>/static-dossier.json`.
- **`src/graph/`** — Optional `graphify` digest (`digest.ts`, Tarjan SCC cycles + two-way pairs) and community-based oversized-area splitter (`splitter.ts`, dynamically budgeted to a safe share of selected scorers' context windows and CLI char caps).
- **`src/discovery/`** — Local subscription CLI/model auto-discovery (`providers.ts`: Claude/Codex model caches; when `~/.t3/userdata/settings.json` has `providerInstances`, those replace the default providers, one per account, with `CLAUDE_CONFIG_DIR`/`CODEX_HOME` passed through `env`) and 3-tier capability routing (`tiers.ts`, the one home of model suitability warnings).
- **`src/llm/`** — Force-fed prompt packer (`prompt-packer.ts`) and provider CLI adapters (`adapters.ts`, `invokeLlmJson` validates every LLM reply against a Zod schema).
- **`src/engine/`** — Code-driven pipeline orchestrator (`pipeline.ts`), mandatory global `workspace` row injection (`workspace-area.ts`), Phase 0 auto-mapper (`mapper.ts`, asks the top model for a map when the repo has no `docs/health/map.json`; saved to the run dir only), and append-only `events.jsonl` emitter (`events.ts`). Zero LLM runner.
- **`src/cli/`** — `commander` CLI (`index.ts`): headless `audit`, `status` (structured progress snapshot over `events.jsonl` via `src/engine/status.ts`), run inspection, `ui` (starts the server, opens the browser) and `wait` (blocks until a run's `events.jsonl` ends in `run.done`/`run.failed`, prints report paths).
- **`src/server/`** — Local-only `Bun.serve` HTTP + SSE API (discovery stream, run launch, `events.jsonl` tail including `/api/runs/:repo/latest/stream`, and opt-in sandboxed `/api/graphify/*` built from an isolated HEAD worktree snapshot via `graphify.ts`) that serves the Preact `ui/` bundle.
- **Simplification & Cut Ledger (Ponytail):** Area scorers emit 6-tag cut candidates (`delete | yagni | shrink | native | stdlib | library`) alongside `scanPonytailMarkers` (`ponytail:` comments with trigger checks). `runBroadRead` embeds cuts, markers, and repo decision docs (`AGENTS.md`, `docs/architecture.md`), then `finalizeBroadRead` deterministically ranks cuts biggest-first and computes `netSavings`. Cuts stay an ungraded, repo-wide ROI ledger in Global Read — separate from the per-area `simplicity` angle.
