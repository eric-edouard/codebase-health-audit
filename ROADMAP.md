# Roadmap

Planned improvements for `codebase-health-audit` to make it faster, framework-agnostic, and easier to inspect live.

## 1. Framework-agnostic & T3-agnostic execution
- Remove any assumption that T3 Code is installed.
- Evaluate whether the engine stays pure Python or moves to TypeScript/Bun with a proper CLI (`commander`) — clean module boundaries, single install.
- Pre-flight model discovery: probe available models/providers, context-window limits, and auto-compaction thresholds before starting a run, so the tool adapts to any model fed to it.

## 2. Live visual web UI (localhost)
- Replace terminal-only progress with a thin, zero-friction local web UI (e.g. Preact + Vite) launched automatically on `localhost`.
- Stream live progress continuously as each stage, area scorer, checker batch, and verdict lands — no waiting 20+ minutes in the dark.

## 3. Force-feed files into scorer prompts + smart area splitting
- Stop relying on scorers to hunt for files via tool calls: pack full source files directly into the scorer prompt (up to the model's safe context budget, e.g. ~300–400k tokens).
- Auto-exclude binary/vendored/lock/generated assets (`.onnx`, `.bin`, `.wav`, `*.min.js`, `*.lock`) from `scopeFiles` before counting tokens or requiring screening rows.
- When an area exceeds the prompt budget, automatically split it into coherent sub-scorers using `graphify` dependency communities (so tightly coupled files stay together in one prompt instead of arbitrary folder cuts).

## 4. Speed optimizations (keep quality, cut wall-clock time ~2–3×)
- **Parallelize `start` commands:** run Tier-1 gates and Tier-2 probes concurrently across CPU cores instead of serially (~4.8m → <30s).
- **Pipeline `prior` rechecks:** only block areas that actually have a `prior` recheck; launch all other areas immediately.
- **Shard slow checker batches:** split checker batches smaller (e.g. ≤15–20 claims instead of 40) so one slow checker batch doesn't stall the whole stage.
- **Promote Tier-3 LLM clauses to Tier-1/Tier-2:** move high-frequency deterministic checks out of LLM screening (currently ~91% of failures are still Tier 3).
