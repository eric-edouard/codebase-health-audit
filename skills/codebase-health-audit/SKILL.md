---
name: codebase-health-audit
description: Thin agent skill for the standalone codebase-health CLI & local web UI — launches detached audits with a live UI and completion notification, tracks token usage & cost, and guides gating-first iterative improvement.
---

# Codebase Health Audit (Agent Skill)

`codebase-health-audit` is a standalone CLI + local web app. This skill teaches an agent how to launch it detached, check back when the audit finishes, and iterate efficiently toward a target grade (`B` or `A`) while converting repeatable findings into deterministic gates.

## Default Flow (Always Detached + Live UI + Completion Check)

Launch every audit (including re-checks and static runs), UI server and UI-started run’s `wait` **outside the turn**. A short `yield_time_ms`, returned exec session ID or shell `&` can still die on interruption. Use a host background job that survives cancellation and notifies on exit. Otherwise use detached tmux as below and schedule a same-thread completion check before handing back.

1. Check for an active worker for this repo before launching. Reattach to an existing run. A stale `running` event alone proves nothing. On Mac, set `repo` to the absolute checkout path and `slug` to its map slug. Use a separate session per job on a dedicated socket.

```bash
cli="$HOME/Work/codebase-health-audit/src/cli/index.ts"
health_job() {
  tmux -L "health-$slug" -f /dev/null new-session -d -s "$1" -c "$repo" "$(command -v bun)" run "$cli" "$@"
}
curl -fsS http://127.0.0.1:4173/api/runs >/dev/null || health_job ui "$repo"
```

2. Run **one** `health_job audit` example below with the requested flags. For a browser-started run use `health_job wait "$repo"` instead. In a separate call verify the UI responds, the worker survives (`tmux -L "health-$slug" list-sessions`) and `bun run "$cli" status "$repo" --json` shows a new matching run ID or terminal result. Investigate a missing worker before retrying.
3. Open and link `http://127.0.0.1:4173/?view=live&repo=<slug>&run=<runId>` on desktop, then end the turn immediately. Headless runs skip opening the browser. Never block on the worker or poll with sleep. On wake check that exact run, rescheduling if still active.
4. A finished audit or wait exits 0 even when incomplete. Inspect coverage before reporting success. List ungraded criteria, unresolved claims, excluded scope, failed slots and missing requested Broad Read. Report unknown usage as unknown. Skip absent files and never rerun a full audit to fill gaps. On completion, read `scoreboard.json` (`criteria`, `fixPackets`, `usage`) and `broad.json` (`systemicRisks`, `cleanCuts`, `needsOwnerDecision`) and present the score, token/cost summary, Broad Read priorities, and Fix Packets.

Never ask the user to manually run terminal commands or open the URL themselves.

## Headless / CLI Mode (no browser)

```bash
# Discover installed local CLIs (claude, codex, agy, gemini, agent) and live models
bun run "$cli" discover --json

# Full dual-provider audit (exits on completion; reports usage and estimated or provider-reported cost)
health_job audit "$repo" \
  --scorer-a claude-overflow::claude-sonnet-5-5 \
  --scorer-b gpt-6.1-sol \
  --broad-model claude-overflow::claude-opus-5-5

# Iterative targeted re-check (reuses validated evidence from the previous run)
health_job audit "$repo" --areas core --angles scale,security --no-broad

# Skeptic-only fast re-check (forces the harsher scorer fresh, with dual fallback)
health_job audit "$repo" --areas engine --angles gating,reliability --skeptic-only --no-broad

# Static-only fast check (0 LLM tokens — Biome, Fallow dead-code + dupes, Oxlint, SwiftLint, Ruff, workspace gating + import graph)
health_job audit "$repo" --static-only --no-publish

# Check live or final progress of an audit run (never grep events.jsonl by hand)
bun run "$cli" status "$repo" --json

# List past runs or compare two runs
bun run "$cli" runs --repo <slug> --json
bun run "$cli" compare <repo-slug> <base-run-id> <head-run-id>

# Export Markdown history + SVG status badges to a dedicated branch (e.g. health-reports)
bun run "$cli" export "$repo" --all --push
bun run "$cli" export "$repo" --print-badges-snippet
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

## Evidence and coverage

- Start with the static-only command above for a mechanical check. A supplied map can run setup and measurements. Review commands first. Generated maps cannot authorize commands.
- Before paid scoring, use `codebase-health plan "$repo" --out "$private_dir" --tokens 150000` with the intended packet budget. It reads the working map against HEAD and runs setup, tools and measurements. Keep the source packets private. Inspect sourceIssues, blocked checks, excluded criteria, missing measurements and oversized packets in the summary and evidence.json. splitChecks counts distinct questions spread across packets. Assignment does not prove coverage. It never calls models or publishes.
- Probe commands stay off unless explicitly enabled with `--trusted-probes` on a supplied map. Review each unique command before opting in. Probe status and locations are leads only.
- Read the local evidence manifest, tool failures, exclusions and unresolved checks before expanding scope. A global question needs its complete scope. Split it only when the requirement really permits independent decisions.
- Report confirmed B decisions separately from exact letters. Include single-source letters, gaps, carried and stale rows, reused slots and optional Broad Read status. Compare only current, matching criteria.
- See [remaining gaps](../../GAPS.md) for the conditions for a paid pilot.

## Exact-Match Model Routing & Telemetry

- Set a mode on every map check. Use all for universal requirements, any for one witness and global for joint evidence. Legacy omissions default to all. Include implementations, generators and relevant tests in scope. Check test claims against production code before proposing fixes.
- Broad Read accepts Codex or Claude in an empty working directory. Pin both scorers and the Broad Read model explicitly. Allow up to two ten-minute attempts.
- For Antigravity scoring, set `HEALTH_AGY_AUTH_FILE` to the absolute path of the existing file login. Never include its contents. The engine uses a temporary profile, checks each part for clipping and rejects tool events. Gemini pricing is an estimate.
- Override models explicitly with `--scorer-a`, `--scorer-b`, `--broad-model`, and `--effort low|medium|high`.
- Model IDs must exactly match a locally discovered model (or a model declared in `$HEALTH_CONFIG` / `~/.config/codebase-health-audit/config.json`); mismatches exit immediately and print the discovered catalog.
- Report token counts (`inputTokens`, `cachedInputTokens`, `cacheWriteTokens`, `outputTokens`) and USD cost (`scoreboard.json` → `usage.total` & `usage.byModel`, plus live `events.jsonl` and historical timing progress bars).

- Read `usage.total.estimated` before reporting dollars. Count input, cache reads, cache writes and output separately. Missing usage is unavailable. Report actual elapsed time and usage, never promise a fixed speedup.
- Let the engine dispatch all ready model calls. Check `status --json` for each provider’s active and queued calls, requested limit, applied limit and reason. A stalled run is quiet, not failed. Verify the worker before retrying.
- Upgrade a serving checkout with `bun run ui:build` and one refresh of the same URL. Never restart a server hosting a live audit. Existing workers retain their original events and limits.
- Separate newly assessed, carried, stale and unknown criteria. `status --json` reports locally reused responses separately from provider cache reads. A stale previous grade is historical only.
- Full audits bypass local reuse. Partial audits compare the previous completed run’s exact scorer inputs including model, effort and imported sources. With `--skeptic-only` the harsher slot runs fresh and ambiguity forces both fresh.

## Rubric Reference

See [grid.md](grid.md) for the criteria ladder (`D → C → B → A`), mandatory `workspace` area, shared angles, and per-kind angles when authoring `docs/health/map.json` for a new repository.
