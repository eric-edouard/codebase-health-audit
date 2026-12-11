---
name: codebase-health-audit
description: Thin agent skill for the standalone codebase-health CLI & local web UI — launches the UI in the user's default browser, waits for the run to finish without polling, and consumes the generated Agent Fix Packets and Broad Read.
---

# Codebase Health Audit (Agent Skill)

`codebase-health-audit` is a standalone CLI + local web app. This skill teaches an agent how to launch it and wake up automatically when the audit finishes.

## Default Interactive Flow (Launch UI + Auto-Wake)

1. Start the local UI server as a **background daemon** (builds `ui/dist` if missing and opens `http://127.0.0.1:4173` in the user's system default browser):

```bash
bun run /path/to/codebase-health-audit/src/cli/index.ts ui <path-to-target-repo>
```

2. In parallel, start `wait` as a **normal background command** (not a daemon) so your harness wakes you up automatically the moment the user's run finishes, while keeping their browser tab alive:

```bash
bun run /path/to/codebase-health-audit/src/cli/index.ts wait <path-to-target-repo>
```

3. When `wait` exits, it prints JSON with `scoreboardPath`, `broadPath`, and `batchesDir` (`batches/*.md`). Read those files and present the score, Broad Read priorities, and Fix Packets.

Never ask the user to manually run terminal commands or open the URL themselves, and never poll with `sleep`.

## Headless / CLI Mode (no browser)

```bash
# Discover installed local CLIs (claude, codex, agy, gemini, agent) and live models
bun run src/cli/index.ts discover

# Full dual-provider audit (exits on completion)
bun run src/cli/index.ts audit <path-to-repo>

# Target specific areas or angles (e.g. single-cell re-audit)
bun run src/cli/index.ts audit <path-to-repo> --areas core --angles scale,security

# Static-only fast check (0 LLM tokens — Biome, Fallow, Oxlint, SwiftLint, Ruff + import graph)
bun run src/cli/index.ts audit <path-to-repo> --static-only

# List past runs or compare two runs
bun run src/cli/index.ts runs
bun run src/cli/index.ts compare <repo-slug> <base-run-id> <head-run-id>
```

## Guided Improvement Loop (Step-by-Step to B or A)

When the user wants to iteratively improve a repo's health score:

1. **Discover & configure (headless or UI):**
   - Run `discover --json` and `runs --repo <slug> --json`.
   - If a previous run exists, default to its models. Otherwise use your host's native question tool to pick **Scorer A**, **Scorer B (opposing provider)**, **Broad Read (top tier)** (showing recommended defaults and flagging too-low tiers), **Target grade** (`B` passing bar recommended, or `A`), **Loop mode** (`Step-by-step Fix Packets` recommended vs `Full waves`), and **Re-check mode** (`Fast — --skeptic-only` recommended to re-run only the harsher scorer between fixes vs `Strict — dual-provider every step`).
2. **Baseline full audit:** Run `audit <repo>` headless (or `ui` daemon + `wait` if watching live) to generate `scoreboard.json`, `broad.json`, and `batches/batch-01.md…`.
3. **Iterate worst-first with one warm builder** (this thread or your host's native builder subagent — T3 `delegate_task`, Claude `Agent`, Codex `spawn_agent`):
   - Feed `batch-01.md` (worst grade, highest projected lift) to the builder, commit the fix, and re-audit **only the touched scope** (`audit <repo> --areas <area> --angles <angles> --skeptic-only`) to save ~10–20× tokens (Broad Read auto-skips on targeted runs).
   - Repeat per Fix Packet (and optionally apply top `cleanCuts` from `broad.json`) until every targeted cell reaches the target grade (`B` or `A`).
4. **Final confirmation pass:** Run one full dual-provider audit (all areas + Broad Read) to confirm the entire matrix meets the target with zero regressions.

## Exact-Match Model Routing

Override models explicitly with `--scorer-a`, `--scorer-b`, `--broad-model`, and `--effort low|medium|high`.
Model IDs must exactly match a locally discovered model (or a model declared in `$HEALTH_CONFIG` / `~/.config/codebase-health-audit/config.json`); mismatches exit immediately and print the discovered catalog.

## Rubric Reference

See [grid.md](grid.md) for the criteria ladder (`D → C → B → A`), shared angles, and per-kind angles when authoring `docs/health/map.json` for a new repository.
