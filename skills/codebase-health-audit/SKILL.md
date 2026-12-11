---
name: codebase-health-audit
description: Grade a codebase's architecture health (structure, modularity, reuse, scale, gating, security, reliability, per-kind angles) using a zero-pollution static engine + dual-provider LLM verification, with live UI and copy-pasteable Agent Fix Packets.
---

# Codebase Health Audit (v2)

Run the standalone Bun/TypeScript CLI from this repository.

## Commands

```bash
# 1. Discover installed local CLIs (claude, codex, gemini, agent) and recommended models
bun run src/cli/index.ts discover

# 2. Run a headless audit (static engine + import graph + dual-provider LLM scorers + Broad Read)
bun run src/cli/index.ts audit <path-to-repo>

# 3. Static-only fast check (0 LLM tokens — Biome, Fallow, Oxlint, SwiftLint, Ruff + import graph)
bun run src/cli/index.ts audit <path-to-repo> --static-only

# 4. Launch the live web UI (discovery flow, model config, live SSE matrix, run history & Fix Packets)
bun run src/cli/index.ts ui <path-to-repo>

# 5. List past runs or compare two runs
bun run src/cli/index.ts runs
bun run src/cli/index.ts compare <repo-slug> <base-run-id> <head-run-id>
```

## Exact-Match Model Routing

Override models explicitly with `--scorer-a`, `--scorer-b`, `--broad-model`, and `--effort low|medium|high`.
Model IDs must exactly match a locally discovered model (or a model declared in `$HEALTH_CONFIG` / `~/.config/codebase-health-audit/config.json`); mismatches exit immediately and print the discovered catalog.

## Rubric Reference

See [grid.md](grid.md) for the criteria ladder (`D → C → B → A`), shared angles, and per-kind angles when authoring `docs/health/map.json` for a new repository.
