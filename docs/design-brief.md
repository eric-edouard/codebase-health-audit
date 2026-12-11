# Product & Flow Brief: `codebase-health-audit` Web UI

Design a local web application (`localhost`, Preact + Vite) for **`codebase-health-audit`** — an open-source, framework-agnostic codebase architecture auditor.

**Design freedom:** You own the visual direction, layout, navigation, typography, and interaction patterns. This brief defines the **user flow, features, states, and real data** the app must support — feel free to be creative with how it looks and feels.

---

## 1. What the Product Does

`codebase-health-audit` grades a repository's architecture health (**A to E**, passing at **B or better**) across subsystem **Areas** (e.g. `memory`, `voice`, `kit`, `host`, `repo`) and **Angles** (`structure`, `modularity`, `reuse`, `scale`, `gating`, `security`, `reliability`, `simplicity`, plus kind-specific angles like `server`, `frontend`, `native`, `agent`, `pipeline`).

Under the hood, plain code runs a fast **zero-pollution static analysis engine** (~10 seconds: Fallow, Biome, Oxlint, ast-grep, Qlty, SwiftLint, Periphery, Ruff, graphify) that deterministically grades ~66% of checks, then fans out **two independent LLM models on two different providers** to score the remaining semantic criteria (with force-fed code context and automatic graph-based splitting for oversized areas), settles disagreements via **cross-model checkers using verbatim code quotes**, runs a web-searched **Reinvented Wheels** check (200+ line custom plumbing replaceable by maintained libraries), and finishes with a **Broad Read** synthesis.

The **exact same UI** serves three purposes:
1. **Launch & configure an audit** directly from the browser.
2. **Watch an audit progress live** (streaming via SSE from `<run>/events.jsonl`) so the user never stares at a blank terminal.
3. **Inspect, compare, and act on completed reports** (also exportable as a standalone offline `report.html`).

---

## 2. Core User Flow

### Phase 1 — Discover & Launch
When no run is active (or when starting a new audit), the user can:
- See the target repository, detected languages (`TypeScript`, `Swift`, `Python`), and current git branch/commit.
- See **auto-discovered local AI subscriptions & CLIs** on their machine (e.g. Claude, Codex, Gemini/Antigravity, Cursor), their sign-in/availability status, context window limits, and live quota remaining (when available).
- Accept the **recommended defaults** or customize:
  - **Slot A & Slot B scorers** (middle tier, two different providers by default) + **thinking effort** (`low` / `medium` / `high`).
  - **Broad Read / Mapper model** (top tier) + thinking effort (or toggle off for fast incremental runs).
  - **Library Swaps (Wheels)** toggle.
  - **Scope:** Incremental since last run (reuses unchanged settled answers at 0 tokens), Full fresh run, Static-only (0 tokens), Specific areas, or Branch Preview (`--ref`, flagged as not saved to history).
- See a quick pre-run preview (how many areas will be scored vs. pinned, and any oversized areas that `graphify` will auto-split into chunks) and click **Start Audit**.

### Phase 2 — Live Run Progress
As soon as the audit starts, results stream in continuously:
- **Pipeline progression:** Preflight/Snapshot → Static Engine (per-tool status, duration, finding counts, skipped/error states) → Semantic Scoring (Slot A & Slot B in parallel, including chunk progress for split areas) → Cross-Checking & Wheels → Broad Read & Final Merge.
- **Every grade cell has a clear live lifecycle:**
  - *Does not apply* (`·`)
  - *Pinned / carried from previous run* (instant, 0 tokens)
  - *Graded by Static Engine* (instant, ~10s, 0 tokens)
  - *Queued* → *Scoring in progress* (showing Slot A & B progress / chunk progress)
  - *Provisional* (1 of 2 scorers finished, waiting on the other)
  - *Disputed → Checking* (models disagreed; cross-checker verifying quotes)
  - *Settled* (final A–E grade, with optional **Confirmed Defect** indicator — real harm never changes the letter, it surfaces as a high-priority badge)
  - *Retrying* (validation failed, e.g. missing quote — auto-retrying with visible reason)
  - *Not assessed / Unruled* (`?`, with clear error or unruled claim explanation)
- **Simplicity** is shown in the grid but visually distinguished as **never counted** toward the passing score.
- **Area pass ratio:** alongside an area's worst grade, users need to tell at a glance whether an area is *1 fix away from passing* (e.g. `E · 9/10 B+`) vs. *broadly failing* (`E · 1/10 B+`).

### Phase 3 — Inspect, Compare & Act
Users can click into anything during or after a run:
- **Criterion & Evidence Inspection:**
  - Full **Clause Ladder (`D → C → B → A`)** showing every failing clause (not just the lowest), which tier answered it (static tool, probe, both LLMs, or cross-checker), and **all** verbatim `file:line` quotes.
  - Side-by-side **Slot A vs. Slot B** reasoning, fixes, and **Cross-Checker ruling** when disputed.
  - **Confirmed Defects** surfaced first.
- **Run History, Progression & 1-Click Commit Access:**
  - Browse past runs by **date and git commit SHA** and see clear progression over time (overall passing score climbing across runs).
  - **Compare any run against a previous run** to see what improved, regressed, stayed carried, or was reworded.
  - **1-click link to the exact commit** (e.g. GitHub commit URL) so the user can immediately inspect the codebase state on which that audit was run.
- **Actionable Fix Handoff ("Fix Batches"):**
  - Failing criteria within an area that share files are grouped into **1-PR Fix Batches** (worst grade first), showing projected score lift (e.g. *"Fixes 3 criteria · 96 → 99 passing"*), all violating files, `graphify` caller blast radius, and exact verification commands.
  - **1-click "Copy Agent Fix Packet"** to hand a complete, self-contained prompt straight to any coding agent.
  - Optional interactive impact preview (see how much the overall score jumps if selected batches are landed).
- **Static Engine Findings:** inspect per-tool results (`Fallow`, `Biome`, `Oxlint`, `ast-grep`, `Qlty`, `SwiftLint`, `Periphery`, `Ruff`, `graphify`), skipped tools, and failures.
- **Dependency & Cycle Exploration (`graphify`):** inspect cross-area import boundaries, two-way area pairs, and import cycles visually.
- **Library Swaps (Reinvented Wheels):** web-verified recommendations showing library, link, estimated `linesDeleted`, files replaced, and migration notes.
- **Broad Read Synthesis:** Folder tree verdict (`sound` or `needs moves` with before/after tree), Top 3 highest-leverage moves, cross-area themes, and convention winners.
- **Errors & Reliability:** any failed tool, scorer retry, or unruled claim is surfaced transparently (never hidden).

---

## 3. Practical Constraints & Real Sample Data

- **Audience:** Developers (should be effortless to scan at a glance — low cognitive load, works great for ADHD readers).
- **Modes:** Light & Dark mode. Must work well on desktop and half-screen split-pane beside an IDE. Grade encoding (`A–E`, `?`, `·`, Defect) should remain legible for colorblind users too.
- **Use realistic data from an actual run (no lorem ipsum):**
  - **Repo:** `life` · commit `27c99af5c` (2026-12-11) · previous run `838e77a4c` (2026-12-11) · early baseline `2ee301f7` (2026-12-10, 23/188 passing).
  - **Areas (18):** `memory`, `voice`, `kit`, `host`, `tooling`, `desk`, `phone`, `capture`, `foundations`, `connector`, `decisions`, `matters`, `android`, `models`, `mac`, `relay`, `addons`, `repo`.
  - **Current score:** `96 of 187 criteria at B or better` (`18 A · 78 B · 52 C · 24 D · 15 E`).
  - **Auto-split example:** `memory` (`1.04M tokens → 3 graphify chunks: 340k / 355k / 345k`).
  - **Static tools example:** `Fallow (2.4s · 38 findings)`, `Biome (1.1s · 14)`, `ast-grep (0.6s · 22)`, `SwiftLint (1.9s · 19)`, `graphify (4.2s · 1 cycle, 3 two-way pairs)`.
  - **Dispute example:** `memory.modularity.read-write-sends` — Slot A (`B`) vs Slot B (`E`) → Checker confirmed `E` (`pages/pages.ts:42: import { recordCorrections }`).
  - **Retry & Unruled examples:** `voice.a` auto-retrying (`missing quote in voice-server/src/queue.ts`); `connector.simplicity.earned-surface|params|a` unruled (`null`).

---

## 4. What We Need From This Design Session

1. **Discover & Launch** experience (local model discovery, effort/scope controls, start audit).
2. **Live Run** experience (showing static tools finished, scoring mid-flight, provisional/disputed/retrying/pinned states all legible).
3. **Inspection & Evidence** experience (drilling into a disputed criterion's clause ladder, verbatim quotes, Slot A vs B vs Checker).
4. **Completed Report, Progression & Action** experience (run comparison with dates + 1-click commit links, Fix Batches + Copy Agent Fix Packet, Library Swaps, Broad Read, and `graphify` dependency view).
5. **Error & Edge States** (tool failure, retry, unruled `?`, first-run empty state) + **Design Tokens** ready for Preact + Vite.
