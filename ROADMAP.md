# Roadmap

Architecture and improvement log for `codebase-health-audit` (grounded in the Life repo audits `2026-12-11-132407720394` & `141726490891` + 2026 static-analysis research).

---

## 1. Zero-Pollution Ephemeral Static Engine ("Max Static, Zero Install")

Analysis of Life's 210 criteria (946 clauses) showed **78% of clauses currently run as Tier-3 LLM**, yet **~66% can be 100% deterministic** and another **21% static-assisted**. Baking a full static-analysis suite directly into the tool eliminates ~80% of LLM work and lets the remaining LLM criteria focus strictly on semantic & architectural judgment.

### Zero-pollution execution contract
- **Never touch the target repo** (`package.json`, lockfiles, `node_modules`, config files) and **never globally install anything on the user's machine** (no `brew install`, no `npm i -g`, no `pip install`).
- **Ephemeral isolated tool runner:** run tools from a self-contained cache (`<runsDir>/.tools/` or `--ephemeral` temp dir that deletes on exit) using:
  - `bunx` / isolated `node_modules` for npm-distributed Rust binaries (`fallow`, `@biomejs/biome`, `oxlint`, `@ast-grep/cli`).
  - Official prebuilt single binaries downloaded on demand for `os/arch` (`qlty`, `ruff`, `swiftlint` on macOS).
  - `uvx` ephemeral venvs for Python tools (`graphify`).
- **Graceful language detection:** only invoke tools for languages present in the repo (starting with **TypeScript, Swift, Python**; extensible plugin interface for other languages). If a platform-specific tool (e.g. `periphery` needing a Swift build index on macOS) is unavailable, mark that check `not assessed`, never crash.
- **Normalized finding schema:** every static tool emits `{tool, rule, angle, file, line, severity, message}` into `<run>/static.json`, which directly grades Tier-1 checks and feeds exact candidate sites into Tier-2 hybrid checks.

### Baked-in static tool stack (all run in parallel on `<run>/src`)

| Tool | Languages | What it catches deterministically (0 LLM tokens) | Ephemeral runner |
|---|---|---|---|
| **Fallow (`3.56+`)** | TS / JS | Dead code & exports, `dupes` (semantic + near-miss clones), `similar-code` (local vector similarity for rewritten duplicates), `health` (`--shallow-directories` grab-bags, `--file-scores` fan-in/out, `--max-file-lines`), `boundaries` + `rule-pack` (`banned-effect` DB/network/shell in pure zones), `type-aware` symbol dead code | `bunx fallow` |
| **Biome (`2.6+`)** | TS / JS | `noExcessiveLinesPerFunction` (catches 400-line closures under file cap), `noExcessiveCognitiveComplexity`, `useNamingConvention`, `noBarrelFile` / `noReExportAll`, `noImportCycles`, custom `.grit` plugins | `bunx @biomejs/biome` |
| **Oxlint + `tsgolint`** | TS | Compiler-grade type-aware rules (`no-floating-promises`, `no-misused-promises`, `no-unnecessary-condition`, `switch-exhaustiveness-check`) at Rust/Go speed | `bunx oxlint` |
| **`ast-grep` (`sg`)** | **TS + Swift + Python** | Unified Rust + Tree-sitter declarative YAML AST rules replacing brittle regex gates (e.g. silent `try?`, raw `Task.sleep`, `#Preview` outside `#if DEBUG`, unbounded queries, design-token literals, bare `except`, `subprocess` without timeout) | `bunx @ast-grep/cli` |
| **`Qlty` CLI** | **TS + Swift + Python** | Cross-language clone/duplication detection + cognitive/cyclomatic complexity (fills Swift & Python duplication gap without Java/PMD) | Prebuilt Rust binary in `.tools/bin` |
| **SwiftLint** | Swift | Cyclomatic complexity, nesting, file/type/function/closure body length, naming, `force_try`, `force_unwrap`, custom SwiftSyntax rules | Prebuilt macOS binary in `.tools/bin` (or PATH) |
| **Periphery** | Swift | Unused files, declarations, parameters, and unused `public` APIs across SPM targets (opt-in / when Swift build index is available) | Prebuilt macOS binary in `.tools/bin` (or PATH) |
| **`swift-bylaws` / `Harmonize`** | Swift | Declarative Swift layer boundaries, dependency cycles, SPM target vs import rules | Optional Swift plugin |
| **Ruff** | Python | Fast Rust lint, complexity, unused imports/vars, bugbear/security rules | Prebuilt Rust binary / `uvx ruff` |
| **`graphify`** | Multi-language | Cross-area import graph, Tarjan SCC cycles, two-way area pairs, **and automatic dependency-community splitting of oversized areas** | `uvx graphify` |

### Resulting split of criteria
- **Retire mechanical LLM criteria** once covered by the baked-in static engine (e.g. 100% of `gating` presence checks, ~70% of `modularity` import/surface checks, file caps, naming, dead code, clone detection).
- **Keep & sharpen semantic LLM criteria (~12–25% of current count):** domain separation of concerns, simplicity/over-engineering, doc/prompt accuracy, subtle scale/hot-path invariants (`O(all-history)` scans, unbounded caches), and web-verified reinvented wheels.

### Four architecture gaps to close in v2
1. **Dedicated `security` angle:** least-privilege capability scopes, stale-request/replay validation, secret handling, boundary schema parsing (no longer buried inside `server`).
2. **First-class `reliability` checks:** silent error swallowing (`try?`), stuck locks/overlapping jobs, missing release verification & rollback, quota/budget bypasses.
3. **Cross-area E2E flow pass:** feed `graphify` cross-area edges + contract pairs into a dedicated pass so 2-area bugs (e.g. server option IDs hardcoded in iOS, mismatched release scripts) don't fall between per-area scorers.
4. **Rich `static-dossier.json` handoff:** static analyzers emit hotspots, clone clusters, effect leaks, and shallow-dir scores directly into the force-fed LLM prompts so scorers start with X-ray vision.

---

## 1b. Scoring System & Agent-Handoff Overhaul ("Fix-Ready Audits")
Auditing `health.py` and Life's `scoreboard.json` revealed why builder agents struggle to fix findings on the first try:
- **Fix quote overwrite bug (`health.py`):** `g["quotes"]` currently maps `clause -> single quote`, silently dropping all other violating files when a clause fails in multiple places. Store **all** problem rows per clause (`clause -> list[quote]`) so a builder fixes all 12 sites in one PR instead of playing whack-a-mole.
- **Show all failing tiers on the ladder (not just the lowest):** when `D` fails (`E`), also surface every failing `C`, `B`, and `A` clause so a builder can jump `E → B` in one pass.
- **Area progress fraction alongside `worst()`:** show both the worst letter and pass ratio (e.g. `E · 9/10 B+` vs `E · 1/10 B+`) so one outlier doesn't look identical to a burning subsystem.
- **Machine-readable Agent Fix Packets (`<run>/batches/batch-NN.md` + JSON):** every Fix Batch outputs a self-contained handoff with: (1) every violating `file:line` + verbatim quote, (2) every failing clause to satisfy, (3) exact verification command (gate/probe/test), (4) `graphify` caller/blast-radius list, and (5) projected grade lift (`E→B`, `+N passing`).
- **Severity / effort tagging:** distinguish `quick surgical fix` vs `cross-file refactor` vs `anchor question (needs owner)` so agents and humans pick highest-leverage moves first.

---

## 2. Code-Driven Orchestration, Model Discovery & Dual Mode (Headless + UI)
- **Eliminate the LLM Runner & early Orchestrator:** plain Bun/TypeScript code owns the entire pipeline (snapshot → parallel static engine → graph split → parallel force-fed scorers → validation/retries → cross-checkers → wheels → merge). LLMs are only invoked for:
  1. **Mapping / re-mapping** (Top tier, once per repo or on drift),
  2. **Semantic Scoring & Cross-Checking** (Middle tier, 2 different providers),
  3. **Wheels Search** (Fast/web-search tier),
  4. **Final Broad Read** (Top tier, fed a complete pre-packed dossier so it does zero discovery).
- **Zero T3 requirement:** standalone **Bun + TypeScript (`commander`)** CLI + local web server.
- **Automatic Local Tool & Model Discovery (inspired by T3 Code):**
  - On startup, probe locally installed subscription CLIs/harnesses (`claude`, `codex`, `gemini` / Antigravity, `cursor` / Grok Build, etc.), list available models, context windows, and live quota when available.
  - Maintain an internal **capability tier grid** (Top tier for Mapping/Broad Read, Middle tier for Scorers/Checkers, Fast/Web tier for Wheels) with **recommended default thinking effort** per model.
- **Two first-class modes:**
  - **Headless Mode (`commander`):** strict CLI arguments (`--scorer-a`, `--scorer-b`, `--broad-model`, `--effort`, `--only`, `--skip`, `--ref`, `--fresh`, `--static-only`, `--json`). Model arguments must **exact-match** a discovered local model (if not found, exit with a clear list of discovered models — never silently swap).
  - **Interactive UI Mode:** open `localhost`, inspect auto-discovered subscriptions/models/quotas, tweak pair/effort/scope if desired, and **launch the audit directly from the UI**, seamlessly transitioning into live streaming progress.
- Keep `config.json` / `HEALTH_CONFIG` support so personal wrappers (e.g. a custom load-balancer) can still pin or override routing cleanly.

---

## 3. Live Visual Web UI (`localhost`)
- Replace terminal-only progress with a thin, auto-launched local web UI (Preact + Vite).
- Stream live progress continuously via SSE/WebSocket as static analyzers, area scorers, checker batches, and verdicts land — no waiting 20+ minutes in the dark.
- **Run history & 1-click commit links:** compare any two runs side by side with dates and commit SHAs, plus 1-click links to the exact commit (e.g. GitHub commit URL) to inspect the codebase state when that audit ran.

---

## 4. Force-Feed Context + Graph-Guided Splitting
- Stop relying on scorers to hunt for files via tool calls: pack full source files directly into the scorer prompt (up to each model's safe context budget, e.g. ~300–400k tokens).
- Auto-exclude binary/vendored/lock/generated assets (`.onnx`, `.bin`, `.wav`, `*.min.js`, `*.lock`) before token counting or screening (in Life, `voice` drops from 2.5M → ~450k tokens immediately).
- When an area still exceeds the prompt budget (e.g. `memory` at 1.04M pure `.ts`, `kit` at 737k pure `.swift`), automatically split it into coherent ≤350k sub-scorers using `graphify` dependency communities so tightly coupled files stay together in one prompt.

---

## 5. Speed & Reliability Fixes (from Life Run Audit)
- **Parallelize `start` commands:** run Tier-1 gates, Tier-2 probes, and built-in static tools concurrently across CPU cores instead of serially (`4.8m` → `<30s`).
- **Don't block all areas on `prior`:** only hold areas with an active `prior` recheck; launch all other areas immediately (saves `~3.7m`).
- **Shard checker batches:** reduce batch cap from `40` → `15–20` claims so one slow checker doesn't stall the stage (saves `~3m`).
- **Fix silent `wheels` skip bug:** ensure `wheels` never silently drops when `wheelsTodo > 0` and `skipWheels` is false (occurred in Life Run 1 with 32 pending candidates).
- **Handle `null` checker rulings:** retry or surface `null` rulings cleanly instead of leaving claims unruled (8 unruled in Life Run 1).
