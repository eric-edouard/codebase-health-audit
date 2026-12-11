# Roadmap

Planned improvements for `codebase-health-audit` — grounded in the Life repo audit (`2026-12-11-132407720394` & `141726490891`).

## 1. Static-First Engine (TypeScript, Swift, Python + `graphify`)
Analysis of Life's 210 criteria (946 clauses) showed **78% of clauses currently run as Tier-3 LLM**, yet **~66% of criteria can be 100% deterministic** and another **21% static-assisted**. Baking static analyzers directly into the tool eliminates ~80% of LLM work and lets the remaining LLM criteria focus strictly on semantic & architectural judgment:
- **Built-in language analyzers (start with TS, Swift, Python; extensible plugin interface for other languages):**
  - **Graph & Modularity (`graphify` + AST):** import direction, cycles (Tarjan SCC), public surface leaks, dead exports, and automatic oversized-area splitting by dependency community.
  - **Structure:** file line caps, grab-bag folders, naming/casing checks, and automatic exclusion of binary/vendored/lock/generated files (`.onnx`, `.bin`, `.wav`, `*.min.js`, `*.lock`).
  - **Ownership & Scale:** single-writer store/table/ledger checks, unbounded reads (missing `LIMIT`/pagination), missing indexes, hardcoded secrets/tokens.
  - **Gating & CI:** verify lint, typecheck, unit/e2e tests, push/PR merge gates, and shrinking baselines automatically (0 LLM clauses for `gating`).
  - **Language-specific checks:** TS (`any`, floating promises, raw `console.log`), Swift (`@MainActor`/threading, force-unwraps, uncanceled `Task`), Python (bare `except`, subprocess without timeout).
- **Tighter LLM criteria:** retire mechanical criteria once baked into static checks; make the remaining ~12–30% semantic criteria sharper (domain boundaries, simplicity/over-engineering, prompt/doc accuracy, subtle invariants, reinvented wheels).

## 2. Framework-Agnostic & T3-Agnostic Architecture
- Remove any assumption that T3 Code is installed.
- Evaluate moving from a single 1,700-line Python script to **Bun + TypeScript (`commander`)** for clean module boundaries, shared types with the UI, and native TS AST tooling.
- **Pre-flight model & context discovery:** probe available providers/models, context-window limits, and auto-compaction thresholds before starting a run so the tool adapts to any model fed to it.

## 3. Live Visual Web UI (`localhost`)
- Replace terminal-only progress with a thin, auto-launched local web UI (Preact + Vite).
- Stream live progress continuously as static checks, area scorers, checker batches, and verdicts arrive.

## 4. Force-Feed Context + Graph-Guided Splitting
- Stop relying on scorers to hunt for files via tool calls: pack full source files directly into the scorer prompt (up to each model's safe context budget, e.g. ~300–400k tokens).
- Auto-exclude binary/vendored/lock/generated assets before token counting or screening.
- When an area exceeds the prompt budget, split it automatically using `graphify` dependency communities so tightly coupled files stay together in one prompt.

## 5. Speed & Reliability Fixes (from Life Run Audit)
- **Parallelize `start` commands:** run Tier-1 gates and Tier-2 probes concurrently across CPU cores instead of serially (`4.8m` → `<30s`).
- **Don't block all areas on `prior`:** only hold areas with an active `prior` recheck; launch all other areas immediately (saves `~3.7m`).
- **Shard checker batches:** reduce batch cap from `40` → `15–20` claims so one slow checker doesn't stall the stage (saves `~3m`).
- **Fix silent `wheels` skip bug:** ensure `wheels` never silently drops when `wheelsTodo > 0` and `skipWheels` is false.
- **Handle `null` checker rulings:** retry or surface `null` rulings cleanly instead of leaving claims unruled (8 unruled in Life Run 1).
