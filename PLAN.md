# Plan: `codebase-health-audit` v2 (Self-Auditing Architecture)

Build v2 of `codebase-health-audit` as a standalone, framework-agnostic **Bun + TypeScript (`commander`)** tool with a **zero-pollution ephemeral static engine**, **local CLI/model auto-discovery**, **code-driven orchestration**, **force-fed graph-split LLM scoring**, **Agent Fix Packets**, and a **live Preact/Vite web UI**.

**Design rule (dogfooding):** `codebase-health-audit` will audit itself and must pass every angle at **B or better** (strict one-way module layers, pure domain core with zero I/O, <300 lines/file, Zod at every boundary, Biome + Fallow + `tsc` + tests in `bun run check`, zero unused abstractions).

---

## Target Module Layout (Strict One-Way Dependency Arrow)

```
src/
  core/        # Pure domain logic, ZERO I/O (schemas, ladder, merge, pinning, batches, fix-packets)
  git/         # Git worktree snapshots, ls-files, diff, commit URL resolution
  discovery/   # Local CLI/subscription detection, model catalog, capability tiers, quota probe
  static/      # Ephemeral zero-pollution tool runner (Fallow, Biome, Oxlint, ast-grep, Qlty, SwiftLint, Periphery, Ruff)
  graph/       # Optional graphify wrapper, Tarjan SCC cycles, two-way pairs, community splitter (<=350k chunks)
  llm/         # Provider adapters (claude, codex, gemini, cursor), force-fed prompt packer, quote validator
  engine/      # Code-driven pipeline orchestrator + append-only events.jsonl emitter + readings.jsonl store
  server/      # Local HTTP + SSE server (live streaming, launch API, run history/compare, static HTML export)
  cli/         # commander CLI (headless exact-match mode + interactive UI launcher)
ui/            # Thin Preact + Vite live web UI (implemented from Claude Design output)
skills/
  codebase-health-audit/  # Thin skill wrapper pointing agents to the CLI
```

Dependency arrow (enforced by Fallow boundaries + `bun run check`):
`core` ← `git`, `discovery`, `static`, `graph`, `llm` ← `engine` ← `server`, `cli`. `ui/` talks to `server/` over HTTP/SSE only.

---

## Milestone 1 — Bun/TS Scaffold, Gates & Pure Domain Core
- [ ] Initialize `package.json` (Bun + TS + `commander` + `zod`), `tsconfig.json`, `biome.json` (`noExcessiveLinesPerFunction`, `noBarrelFile`, `noImportCycles`), `.fallowrc.json` (layer boundaries + dupes), `.githooks/pre-push`, and `bun run check`.
- [ ] Write `src/core/schemas.ts` (Zod schemas for `map.json`, `config.json`, `static-dossier.json`, `raw.json`, `check.json`, `events.jsonl`, `scoreboard.json`, `readings.jsonl`, `fix-packet.json`).
- [ ] Port pure domain modules with 100% unit test coverage (zero I/O):
  - `src/core/ladder.ts` (D→C→B→A grading, defect badges, `simplicity` uncounted, area pass-ratio `9/10 B+` alongside `worst()`).
  - `src/core/quotes.ts` (whitespace-normalized verbatim quote matcher + **multi-quote fix**: `clause -> Quote[]` so zero violating files are ever overwritten).
  - `src/core/merge.ts` (dual-provider settlement, cross-checker rulings, `null` handling, single-scorer pass rejection, `from` trend continuity).
  - `src/core/pinning.ts` (`--since last` carry-forward rules + per-area `prior` recheck isolation so untouched areas never block).
  - `src/core/batches.ts` & `src/core/fix-packets.ts` (1-PR batch grouping + self-contained Agent Fix Packets with all `file:line` quotes, all failing ladder clauses, verification command, blast radius, and projected score lift).
- [ ] Add `docs/architecture.md` and `docs/health/map.json` for `codebase-health-audit` itself so we can dogfood from Milestone 1.

## Milestone 2 — Git Snapshots, Subprocess Runner & Ephemeral Static Engine
- [ ] Implement `src/git/snapshot.ts`: detached worktree snapshot, `ls-files`, diff, remote commit URL builder (for 1-click commit links), and automatic exclusion of binary/vendored/lock/generated files (`.onnx`, `.bin`, `.wav`, `*.min.js`, `*.lock`).
- [ ] Implement one shared `src/static/exec.ts` (bounded-concurrency subprocess runner with timeout + process-group kill, zero shell injection).
- [ ] Implement `src/static/tools.ts`: zero-pollution ephemeral tool cache (`<runsDir>/.tools/`, `--ephemeral` wipe option; never touches target repo or global PATH) running detected-language tools in parallel:
  - TS/JS: `fallow` (`3.56+` via `bunx`), `@biomejs/biome` (`2.6+` via `bunx`), `oxlint` (`bunx`).
  - Cross-language (TS + Swift + Python): `@ast-grep/cli` (`bunx`), `qlty` (prebuilt binary).
  - Swift: `swiftlint`, `periphery` (prebuilt macOS binaries or PATH; graceful `skipped` on non-macOS/non-Swift).
  - Python: `ruff` (`uvx` / prebuilt binary).
- [ ] Normalize all tool outputs into `<run>/static-dossier.json` (Tier-1 deterministic grades + Tier-2 candidate hits + hotspots/clone clusters/effect leaks for LLM handoff) and parallelize repo-defined Tier-1/Tier-2 commands (`start` 4.8m → <30s).

## Milestone 3 — `graphify` Integration & Oversized-Area Splitter
- [ ] Implement `src/graph/digest.ts` (`uvx graphify` ephemeral runner, iterative Tarjan SCC cycles, two-way area pairs, language trust filter `>=80%` & `>=30` pairs).
- [ ] Implement `src/graph/splitter.ts`: computes per-area token counts (after binary exclusion); when an area exceeds the model's safe force-feed budget (default ~350k tokens), partitions it into coherent sub-chunks using `graphify` dependency communities.
- [ ] Emit structured graph edges (`<run>/graph-summary.json`) for both the UI dependency mini-map and `fix-packets` caller blast radius.

## Milestone 4 — Local CLI/Model Auto-Discovery & Headless `commander` CLI
- [ ] Implement `src/discovery/providers.ts`: probes locally installed subscription harnesses (`claude`, `codex`, `gemini`/Antigravity, `cursor`), discovers available models, context windows, and optional live quota (with `config.json` / `HEALTH_CONFIG` override support for thin wrappers).
- [ ] Implement `src/discovery/tiers.ts`: maps discovered models into 3 capability tiers (Top = Mapping & Final Broad Read; Middle = Scorers & Cross-Checkers on 2 providers; Fast/Web = Wheels) with recommended default thinking effort.
- [ ] Implement `src/cli/index.ts` (`commander`):
  - `health audit <repo>` (headless mode with strict exact-match `--scorer-a`, `--scorer-b`, `--broad-model`, `--effort`, `--only`, `--skip`, `--paths`, `--ignore`, `--ref`, `--fresh`, `--static-only`, `--json`; exits cleanly with discovered model list on mismatch).
  - `health ui [repo]` (launches local server + browser on the Discover & Launch screen).
  - `health discover`, `health check`, `health state`, `health runs`, `health compare <runA> <runB>`.

## Milestone 5 — Code-Driven LLM Pipeline (Force-Fed Prompts, Checkers, Wheels, Broad Read)
- [ ] Implement `src/llm/prompt-packer.ts`: packs full source files + `static-dossier.json` slice directly into each scorer/sub-chunk prompt (up to the model's safe context cap) — eliminating slow file-hunting tool calls.
- [ ] Implement `src/llm/adapters.ts`: clean adapter per CLI/provider (stdin/file prompt passing, thinking effort flags, JSON extraction, bounded retries).
- [ ] Implement `src/engine/pipeline.ts`: pure code orchestration (zero LLM runner, zero early orchestrator!):
  1. Snapshot + parallel static engine + `graphify` split (~10–15s).
  2. Per-area `prior` rechecks (non-blocking for other areas).
  3. Parallel dual-provider semantic scorers (including dedicated `security`, `reliability`, and cross-area E2E flow checks) + automatic 1-retry on validation failure.
  4. Sharded cross-model checker batches (≤15–20 claims/batch, grouped by file) + wheels web-search agent (fixing the silent skip bug!).
  5. Deterministic merge → `scoreboard.json`, `readings.jsonl`, and `<run>/batches/batch-NN.md` Agent Fix Packets.
  6. Final Broad Read (Top-tier model, fed pre-packed dossier, zero discovery) → `broad.md` + `promotion.json`.
- [ ] Emit append-only `<run>/events.jsonl` on every state transition.

## Milestone 6 — Local HTTP/SSE Server & Preact/Vite Live UI *(after Claude Design)*
- [ ] Implement `src/server/index.ts`: Bun HTTP server serving `GET /api/discover`, `POST /api/runs` (launch from UI), `GET /api/runs/:id/stream` (SSE replay + live tail of `events.jsonl`), `GET /api/runs/:id/compare/:otherId`, and `GET /api/runs/:id/export` (standalone offline `report.html`).
- [ ] Implement `ui/` (Preact + Vite) directly from the Claude Design output:
  - Discover & Launch screen
  - Live Run Mission Control (all 9 cell states, static tool strip, retry/error/unruled visibility)
  - Inspector (Clause Ladder, all quotes, Slot A vs B vs Checker)
  - Completed Report (Run comparison + dates + 1-click commit links, Fix Batches + 1-click Copy Agent Fix Packet, Library Swaps, Broad Read, `graphify` cycle/boundary view).

## Milestone 7 — Dogfood Audit & Public Release
- [ ] Run `codebase-health-audit` **on itself** (`health audit .`) and fix every criterion below **B**.
- [ ] Update `skills/codebase-health-audit/SKILL.md` to delegate to the new CLI, retire the old 1,700-line Python monolith (`health.py`), and update `README.md`.

---

## Debt Plan
- **Retire Python monolith (`health.py` + `report.py`):** deleted in Milestone 7 once all 54 existing test behaviors are ported to Bun tests and passing.
- **No `any`, no barrel files, no grab-bag modules:** enforced from Milestone 1 by `biome.json` (`noExcessiveLinesPerFunction: 80`, `noBarrelFile`, `noImportCycles`) and `.fallowrc.json` (strict layer boundaries + semantic dupes).
- **Zero unvalidated external boundaries:** every subprocess stdout, config file, map file, and LLM JSON response is parsed through a single Zod schema in `src/core/schemas.ts`.
- **Single subprocess & temp-file lifecycle:** one shared `exec.ts` (process-group kill on timeout) and guaranteed worktree/ephemeral cleanup on exit or `SIGINT`.
