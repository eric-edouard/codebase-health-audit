---
name: codebase-health-audit
description: Thin agent skill for the standalone codebase-health CLI & local web UI — launches the UI in the user's default browser, waits for the run to finish without polling, tracks token usage & cost, and guides gating-first iterative improvement.
---

# Codebase Health Audit (Agent Skill)

`codebase-health-audit` is a standalone CLI + local web app. This skill teaches an agent how to launch it, wake up automatically when the audit finishes, and iterate efficiently toward a target grade (`B` or `A`) while converting repeatable findings into deterministic gates.

## Default Flow (Always Async + Live UI + Auto-Wake)

Never run `audit` or `wait` synchronously in a way that blocks the user's thread while the audit is running — if the user wants to watch or steer, interrupting a blocking command kills the audit. Always:

1. **Ensure the local UI server is running** as a **background daemon** (if `http://127.0.0.1:4173` is not already reachable, start `ui` — it builds `ui/dist` if missing and opens the user's system default browser on desktop):

```bash
curl -sf http://127.0.0.1:4173/api/runs >/dev/null || \
  bun run /Users/ericedouard/Work/codebase-health-audit/src/cli/index.ts ui <path-to-target-repo>
```

2. **Launch the audit asynchronously in the background** (never blocking the turn):
   - If the user is starting the run from the browser UI: start `wait <path-to-target-repo>` as a **background task** so your harness wakes you up when the run finishes.
   - If you are launching a CLI run directly (`audit <path-to-target-repo> ...`): start `audit` as a **background task** (no separate `wait` needed — the background task completion wakes you up), wait 2–3s for the new run directory under `~/.local/share/codebase-health-audit/<slug>/` to appear, and open its live URL in the default browser when on desktop (`open "http://127.0.0.1:4173/?view=live&repo=<slug>&run=<runId>"`).
3. **Immediately reply with the clickable live UI link** (`http://127.0.0.1:4173/?view=live&repo=<slug>&run=<runId>` or `http://127.0.0.1:4173/`) and **end your turn** so the user can watch live or send messages while the background audit runs.
4. When the background `audit` / `wait` finishes and wakes you up, read `scoreboard.json` (`criteria`, `fixPackets`, `usage`) and `broad.json` (`systemicRisks`, `cleanCuts`, `needsOwnerDecision`) and present the score, token/cost summary, Broad Read priorities, and Fix Packets.

Never ask the user to manually run terminal commands or open the URL themselves, and never poll with `sleep`.

## Headless / CLI Mode (no browser)

```bash
# Discover installed local CLIs (claude, codex, agy, gemini, agent) and live models
bun run src/cli/index.ts discover --json

# Full dual-provider audit (exits on completion; reports usage and estimated or provider-reported cost)
bun run src/cli/index.ts audit <path-to-repo> \
  --scorer-a claude-overflow::claude-sonnet-5-5 \
  --scorer-b gpt-6.1-sol \
  --broad-model claude-overflow::claude-opus-5-5

# Iterative targeted re-check (reuses validated evidence from the previous run)
bun run src/cli/index.ts audit <path-to-repo> --areas core --angles scale,security --no-broad

# Skeptic-only fast re-check (forces the harsher scorer fresh, with dual fallback)
bun run src/cli/index.ts audit <path-to-repo> --areas engine --angles gating,reliability --skeptic-only --no-broad

# Static-only fast check (0 LLM tokens — Biome, Fallow dead-code + dupes, Oxlint, SwiftLint, Ruff, workspace gating + import graph)
bun run src/cli/index.ts audit <path-to-repo> --static-only

# Check live or final progress of an audit run (never grep events.jsonl by hand)
bun run src/cli/index.ts status <path-to-repo> --json

# List past runs or compare two runs
bun run src/cli/index.ts runs --repo <slug> --json
bun run src/cli/index.ts compare <repo-slug> <base-run-id> <head-run-id>

# Export Markdown history + SVG status badges to a dedicated branch (e.g. health-reports)
bun run src/cli/index.ts export <path-to-repo> --all --push
bun run src/cli/index.ts export <path-to-repo> --print-badges-snippet
```

## GitHub Markdown History & README Status Pills (Opt-In)

- A repo opts into automatic Markdown + SVG badge publishing (on every full or partial audit) by adding `docs/health/publish.json`:
  ```json
  { "mode": "branch", "dir": "docs/health", "branch": "health-reports", "push": true, "badges": true }
  ```
- On first setup for a repo without `docs/health/publish.json`, ask the user once whether they want automatic GitHub Markdown history on `health-reports` and the 4 status pills on `README.md`. Never create `publish.json` or edit `README.md` without approval.
- Publishing runs in an isolated temporary worktree on `health-reports` — it never dirties the user's working tree or `main`. Pass `--no-publish` on `audit` to skip publishing for a throwaway run.

## Guided Improvement Loop (Gating-First, Step-by-Step to B or A)

When the user wants to iteratively improve a repo's health score:

1. **Discover & configure (headless or UI):**
   - Run `discover --json` and `runs --repo <slug> --json`.
   - If a previous run exists, default to its models. Otherwise use your host's native question tool to pick **Scorer A**, **Scorer B (opposing provider)**, **Broad Read (top tier)** (showing recommended defaults and flagging too-low tiers), **Target grade** (`B` passing bar recommended, or `A`), **Loop mode** (`Step-by-step Fix Packets` recommended vs `Full waves`), and **Re-check mode** (`Fast — --skeptic-only` recommended vs `Strict — dual-provider every step`).
2. **Baseline full audit:** Launch `audit <repo>` **asynchronously in the background** with the local UI server running, open the live run URL in the default browser, give the user the clickable link, and end your turn to wait for completion. Once woken, read `scoreboard.json` (`fixPackets` and `usage` tokens/cost) and `broad.json` (`cleanCuts` and `needsOwnerDecision`).
3. **Iterate worst-first with one warm builder** (this thread or your host's native builder subagent — T3 `delegate_task`, Claude `Agent`, Codex `spawn_agent`):
   - **Gating-first:** for every repeatable finding you fix, convert it into a deterministic gate (Biome/GritQL lint rule, Fallow boundary/dead-code/dupes rule, tsconfig/script coverage, or unit/self-audit test) so it can never regress.
   - Feed the top Fix Packet from `scoreboard.json` (worst grade, highest projected lift) to the builder, commit the fix, and re-audit **only the touched scope** (`audit <repo> --areas <area> --angles <angles> --no-broad`, plus `--skeptic-only` when only one scorer disagreed). Batch fixes sharing the same scope. Check stale criteria before claiming the target is met.
   - Repeat per Fix Packet (or wave) until every targeted cell reaches the target grade (`B` or `A`) or the agreed wave cap is reached.
4. **Final confirmation pass:** Run one full dual-provider audit (all areas + Broad Read) to confirm the entire matrix meets the target with zero regressions and log final token/cost totals.

## Exact-Match Model Routing & Telemetry

- Override models explicitly with `--scorer-a`, `--scorer-b`, `--broad-model`, and `--effort low|medium|high`.
- Model IDs must exactly match a locally discovered model (or a model declared in `$HEALTH_CONFIG` / `~/.config/codebase-health-audit/config.json`); mismatches exit immediately and print the discovered catalog.
- Report token counts (`inputTokens`, `cachedInputTokens`, `cacheWriteTokens`, `outputTokens`) and USD cost (`scoreboard.json` → `usage.total` & `usage.byModel`, plus live `events.jsonl` and historical timing progress bars).

- Read `usage.total.estimated` before reporting dollars. Count input, cache reads, cache writes and output separately. Missing usage is unavailable. Report actual elapsed time and usage, never promise a fixed speedup.
- Separate newly assessed, carried, stale and unknown criteria. `status --json` reports locally reused responses separately from provider cache reads. A stale previous grade is historical only.
- Full audits bypass local reuse. Partial audits compare the previous completed run’s exact scorer inputs including model, effort and imported sources. With `--skeptic-only` the harsher slot runs fresh and ambiguity forces both fresh.

## Rubric Reference

See [grid.md](grid.md) for the criteria ladder (`D → C → B → A`), mandatory `workspace` area, shared angles, and per-kind angles when authoring `docs/health/map.json` for a new repository.
