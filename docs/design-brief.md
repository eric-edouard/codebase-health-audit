# Design Brief: `codebase-health-audit` Live Web UI

Use this brief to design the local web UI (`localhost`, Preact + Vite) for **`codebase-health-audit`** — an open-source, framework-agnostic architecture health auditor that runs deterministic static analyzers (Fallow, Biome, Oxlint, ast-grep, Qlty, SwiftLint, Ruff, graphify) followed by dual-provider semantic LLM scorers, cross-model checkers, and a library-swap researcher.

---

## 1. Product Goal & Design Ethos

- **What it replaces:** Staring at a terminal for 5–20 minutes waiting for a static HTML report at the end.
- **What it must feel like:** A calm, high-craft **live mission control** that starts showing real architectural signal within **5 seconds** (as static analyzers finish) and progressively populates the **Areas × Angles A–E Grade Matrix** as dual-provider LLM scorers, cross-checkers, and wheels checks stream in.
- **Full lifecycle in one UI:** The **exact same web app** covers all 3 phases seamlessly:
  1. **Launch & Discovery Screen** (auto-detects local subscription CLIs, models, context windows & quotas; lets you configure pair, thinking effort & scope and click **Start Audit** right in the browser),
  2. **Live Run Mode** (connected via SSE to `<run>/events.jsonl` on `localhost` while plain code orchestrates static analyzers + LLM workers — no LLM runner needed), and
  3. **Completed / Static Report Mode** (frozen snapshot inspectable offline or shared as `report.html`, with diff comparison against previous runs).
- **Audience & Cognitive Load:** Developers (including ADHD readers) who want to glance at the screen and instantly know:
  1. *Where are we right now, and how much is left?*
  2. *What is passing (B+), what is failing (C–E), and what has a confirmed bug/defect?*
  3. *What broke or needs my attention (retries, unruled claims, tool errors)?*
  4. *What are the highest-leverage fixes (1-PR batches, library swaps, top 3 moves)?*

---

## 2. Visual System & Constraints

- **Stack:** Preact + Vite (thin, fast, zero heavy UI frameworks).
- **Theme:** First-class **Dark & Light mode** (system-aware + manual toggle). Clean, architectural editorial aesthetic — crisp typography (sans-serif UI + monospace for file paths, quotes, SHAs, and criterion IDs), high contrast, generous breathing room. Avoid generic SaaS gradients or noisy neon dashboards.
- **Grade Encoding (must work for colorblind users too):**
  - `A` (Best — deep teal/emerald), `B` (Pass / Done Line — green), `C` (Partial — amber), `D` (Mostly missing — orange), `E` (Absent — crimson).
  - `?` (Not assessed / unruled — diagonal hatched stripe, neutral).
  - `·` (Does not apply — subtle muted dot).
  - **Simplicity column:** visually distinct (dashed outline or muted badge) to signal "shown, never counted toward passing".
  - **Confirmed Defect badge:** high-priority crimson/amber indicator overlaid on a cell or criterion row (harm never changes the letter grade; it surfaces as a badge listed first).
- **Responsive Layout:** Primary target is desktop (1280px–1600px) and half-screen split-pane (~720px–900px) beside an IDE. Graceful collapse on narrow viewports.

---

## 3. Information Architecture (Views & Navigation)

Persistent **Top Header** + **Left Rail** (collapsible on narrow screens) + **Main Canvas** + **Right Slide-Over Inspector Drawer** (opens when clicking any cell, area, static tool, or active worker):

### Top Header (always visible, ~56px)
- Repo name + git commit SHA (`27c99af5c`) + branch/preview pill (if `--ref` preview, clearly flagged *"Preview — not saved to history"*).
- **Live Status Pill:** e.g. `Running · Stage 2/5 (Scoring) · 2m 14s elapsed` or `Done · 96/187 at B+ (+4 vs last run)`.
- Active model pair indicator (e.g. `Slot A: Claude Sonnet · Slot B: GPT-5.4`) + quick actions: **Run History switcher**, **Dark/Light toggle**, **Export Static HTML**.

### Left Rail
0. **+ New Audit (Launch Screen)** — opens the interactive discovery & run launcher.
1. **Overview (Grade Grid)** — default view during/after a run.
2. **Static Engine** — status & findings of all ephemeral static tools (`Fallow`, `Biome`, `Oxlint`, `ast-grep`, `Qlty`, `SwiftLint`, `Ruff`, `graphify`).
3. **Areas** — list of every area with its live overall grade pill (pulsing while running, solid when settled) + defect dot if any.
4. **Across Areas** — `Broad Read` (Folder tree moves, themes, top 3 moves), `Library Swaps` (Reinvented wheels), `Fix Batches` (1 PR per batch), `Issues & Errors` (retries, failures, unruled claims).

---

## 3b. Launch & Discovery Screen (Starting an Audit from the UI)

Shown when opening the app with no active run (or clicking **+ New Audit**). Must feel effortless (one click to run with smart defaults, full control if you want to tweak):

- **Repo & Target Strip:** Repo name, detected languages (`TypeScript · Swift · Python`), git branch/ref selector (default branch or `--ref` preview toggle), and scope selector (`Incremental since last`, `Full fresh`, `Static only (0 tokens)`, or `Pick specific areas`).
- **Discovered Providers & Subscriptions Card:** Auto-detected local CLIs/subscriptions (`Claude`, `Codex`, `Gemini / Antigravity`, `Cursor`, etc.) with crisp status pills (`Ready · 72% quota`, `Not installed`, `Signed out`, `Low quota`).
- **Model Tier Assignment (pre-filled with recommended defaults, all editable):**
  - **Slot A Scorer (Middle tier)** + thinking effort selector (`low` / `medium (recommended)` / `high`) + context window badge (`200k` / `500k` / `1M`).
  - **Slot B Scorer (Middle tier — enforces different provider from Slot A by default)** + effort selector + context badge.
  - **Final Broad Read / Mapper (Top tier)** + effort selector (runs only at the end with pre-packed dossier, or toggle off for fast incremental runs).
  - **Library Swaps (Wheels):** toggle on/off + auto-selected web-search model.
- **Pre-run Estimate & Primary CTA:** Shows estimated static time (~10s), areas to score vs. pinned (0 tokens), any `graphify` auto-splits (`memory → 3 chunks`), and a prominent **"Start Audit"** button that immediately transitions into the Live Run Overview.

---

## 4. The Live Grade Matrix (Hero Component)

The centerpiece of the **Overview** screen is the **Areas (rows) × Angles (columns)** matrix, preceded by a compact **Progress & Stage Bar**.

### A. Stage Pipeline Strip (above the matrix)
5 horizontal stages with live timers, counts, and status icons:
1. **Preflight & Snapshot** (`done · 4s`) — git worktree, binary/vendored exclusion, model context check.
2. **Static Engine** (`done · 11s · 8 tools · 140 checks graded`) — expandable pills for each tool (green check, gray skipped/N/A, red error).
3. **Semantic Scoring** (`running · 14/22 workers · 1m 48s`) — shows parallel progress for Slot A & Slot B (including auto-split sub-areas like `memory#1`, `memory#2`, `memory#3`).
4. **Cross-Checking & Wheels** (`running · 1/3 batches · wheels searching`) — shows live confirmed / refuted / null counts.
5. **Broad Read & Merge** (`queued`) — folder tree moves, cross-area synthesis, final `report.html`.

### B. Cell Lifecycle States (CRITICAL — every state must be visually distinct!)
Every cell in the Areas × Angles grid transitions smoothly through these exact states:
1. **Not Applicable (`·`)** — muted dot, non-interactive.
2. **Pinned / Carried (0 tokens)** — shows grade immediately at `t=0` with a subtle pin icon + tooltip (`Carried from 2026-12-10 · unchanged`).
3. **Static-Graded (Tier 1, 0 tokens)** — snaps to its final A–E grade within ~10s with a tiny lightning/bolt micro-indicator.
4. **Queued (LLM)** — soft skeleton tile waiting for its worker.
5. **Scoring (In Progress)** — animated shimmer/progress ring showing two mini-dots for Slot A and Slot B (e.g. `A: running · B: running`). If the area was graph-split (e.g. `memory` → 3 chunks), shows chunk progress (`2/3 chunks`).
6. **Provisional (1 of 2 scorers done)** — shows Slot A's grade in a **translucent / outlined** tile with a pulsing indicator for Slot B (`B? · waiting on Slot B`).
7. **Disputed → Checking** — when Slot A and Slot B disagree on a false clause, cell shows a split/amber pulse badge (`Checking 3 claims…`) until the cross-checker rules.
8. **Settled (Final A–E)** — solid grade tile. Optional micro-indicators:
   - **Trend delta** (`↑` improved / `↓` regressed vs last run).
   - **Defect dot** (confirmed real harm badge).
   - **Disputed corner mark** (if Slot A and Slot B differed by ≥2 letters).
9. **Retrying / Error / Unruled (`?`)** —
   - **Retrying:** amber spinner + `Retry 1/1` (hover/click shows exact validation error, e.g. *"Missing quote in `src/a.ts`"*).
   - **Failed / Unruled:** hatched `?` tile with red/amber warning indicator; clicking opens the exact failure reason or unruled claim.

### C. Filter & Focus Bar (below the matrix)
- Search box (filters criteria by ID, question, file path, or quote).
- Quick toggles: `Failing (< B)` (default on), `Confirmed Defects`, `Disputed`, `Show Passing (A/B)`, `Static vs LLM`.

---

## 5. Right Slide-Over Inspector Drawer (Clicking Anything)

Clicking any **grid cell**, **criterion row**, **running worker**, or **static tool** opens a clean right-hand drawer without losing your place on the grid:

- **When clicking a Cell / Criterion:**
  - Header: Criterion ID (`memory.scale.whole-reads`), Question, Final Grade Pill, Trend (`Was D → B`), Tier breakdown (`2 static · 1 hybrid · 1 LLM`), and **Defect Badge** (if any).
  - **Clause Ladder Visual (D → C → B → A):** shows each yes/no clause, which tier answered it (`Static: Fallow`, `Probe`, `Both LLMs`, `Checker confirmed`), and **exact verbatim code quote** with `file:line` monospace block.
  - **Slot A vs Slot B Side-by-Side (when LLM-scored):** shows both models' grades, `why`, and `fix` — and if disputed, shows the **Cross-Checker's ruling & counter-quote**.
  - **Live Worker State (if still running):** shows elapsed time, context size (`284k / 400k tokens`), chunk split info, and any retry error log.
- **When clicking a Static Tool (e.g. `Fallow` or `ast-grep`):**
  - Tool version, execution time (`2.1s`), ephemeral binary status, total findings grouped by rule and file, and which criteria it graded.

---

## 6. Secondary Views & High-Impact ("Wow Factor") Features

1. **Static Engine View:** Cards/table for each tool (`Fallow`, `Biome`, `Oxlint`, `ast-grep`, `Qlty`, `SwiftLint`, `Periphery`, `Ruff`, `graphify`) showing status (`running`, `done`, `skipped — no Swift files`, `failed`), duration, and expandable findings list.
2. **Fix Batches View + "1-Click Agent Fix Packet":** Ordered list of **1-PR batches** (worst grade first). Each card shows: worst grade pill, **projected score lift** (e.g. `Lifts 3 criteria · 96 → 99 passing`), all failing `file:line` sites (never just 1), blast radius (callers from `graphify`), exact verification command, and a **"Copy Agent Fix Packet"** button that copies a complete, self-contained prompt for any coding agent.
3. **Area Pass-Ratio Micro-Badges:** Every area row in the Grid and Left Rail shows both the `worst()` letter AND its pass fraction (e.g. `E · 9/10 B+` vs `E · 1/10 B+`) with a tiny stacked health bar, so a single outlier is visually distinct from a systemic mess.
4. **Interactive Dependency & Cycle Mini-Map (`graphify`):** Clicking a `modularity` failure or two-way area pair shows a clean visual diagram of the illegal import arrows and SCC cycles (hover to see exact `file -> file` edges).
5. **Run-over-Run Progress Sparkline & Impact Simulator:** Header sparkline showing passing % climbing across historical runs (`readings.jsonl`), plus interactive checkboxes on Fix Batches/Top 3 Moves to preview *"If we land these 3 PRs, score jumps from 51% → 66%"*.
6. **Library Swaps (Reinvented Wheels) View:** Cards for each web-verified `replace` recommendation: recommended library + link, estimated `linesDeleted`, files replaced, migration effort, and adoption/last-release metadata.
7. **Broad Read View:** Clean typographic rendering of:
   - **Folder Tree Verdict** (`sound` or `needs moves`) with side-by-side before/after tree diff.
   - **Top 3 Highest-Leverage Moves** (numbered highlight cards).
   - **Cross-Area Themes & Convention Winners**.
8. **Errors & Reliability Panel (surfaced prominently if count > 0):**
   - Lists any failed static tool, scorer validation retry (with exact error), timed-out worker, or unruled checker claim — never buried or silent.

---

## 7. Real Sample Data to Design With (No Lorem Ipsum!)

Use realistic data from an actual run so visual hierarchy and density are tested honestly:
- **Repo:** `life` · commit `27c99af5c` · 18 areas (`memory`, `voice`, `kit`, `host`, `tooling`, `desk`, `phone`, `capture`, `foundations`, `connector`, `decisions`, `matters`, `android`, `models`, `mac`, `relay`, `addons`, `repo`).
- **Passing score:** `96 of 187 criteria at B or better` (with grade distribution bar: `18 A · 78 B · 52 C · 24 D · 15 E`).
- **Oversized area split example:** `memory` (`1.04M tokens → split via graphify into 3 chunks: memory#1 340k, memory#2 355k, memory#3 345k`).
- **Static engine example:** `Fallow (2.4s · 38 findings)`, `Biome (1.1s · 14 findings)`, `ast-grep (0.6s · 22 findings)`, `SwiftLint (1.9s · 19 findings)`, `graphify (4.2s · 1 cycle, 3 two-way pairs)`.
- **Dispute example:** `memory.modularity.read-write-sends` — Slot A (`B`) vs Slot B (`E`) → Checker confirmed Slot B (`E`), quote `pages/pages.ts:42: import { recordCorrections }`.
- **Error / Retry example:** `voice.a` failed validation (`missing quote in voice-server/src/queue.ts`), auto-retrying (`Attempt 2/2`).
- **Unruled example:** `connector.simplicity.earned-surface|params|a` — checker returned `null`.

---

## 8. Deliverables Requested from the Design Session

1. **Launch & Discovery Screen** — showing auto-discovered local subscriptions/quotas, 3-tier model + thinking-effort pickers (pre-filled with recommended defaults), scope selector, and the **Start Audit** CTA.
2. **Full Desktop Overview (Live Run in Progress)** — showing static engine complete, scoring mid-flight with provisional/disputed/retrying/pinned/static cells all visible simultaneously.
3. **Right Slide-Over Inspector Drawer (Open)** — inspecting a disputed criterion with Clause Ladder (D→C→B→A), verbatim quotes, and Slot A vs Slot B vs Checker ruling.
4. **Completed Run State** — clean summary bar, settled grid with pass-ratio micro-bars, and a glimpse of the Fix Batches ("Copy Agent Fix Packet") + Library Swaps + Broad Read + `graphify` mini-map views.
5. **Error & Edge-Case States** — failed static tool banner, worker retry badge, unruled `?` cell, and empty/first-run mapping state.
6. **Design Tokens & Component Spec** — CSS variables (light & dark), typography scale, grade colors + patterns, and spacing rules ready to implement directly in Preact + Vite.
