# codebase-health-audit

Grade a codebase's architecture health (**A to E**, passing at **B**) on a fixed per-repo grid of yes/no checks — scored by two models on two different providers, settled by verbatim quotes from the code, plus a web-searched list of homemade plumbing a maintained library handles better.

## Install

```bash
npx skills add eric-edouard/codebase-health-audit -g
```

## How it works

1. **Map once (`docs/health/map.json`):** splits the repo into subsystem areas and criteria across shared angles (`structure`, `modularity`, `reuse`, `scale`, `gating`, `simplicity`) plus kind-specific angles (`server`, `frontend`, `pipeline`, `agent`, `library`, `infra`, `scripts`, `native`) and a `repo` row. Every tracked file must be covered or excluded.
2. **Cheapest-first 3-tier execution:**
   - **Tier 1 (`measured`):** deterministic repo gates (0 tokens).
   - **Tier 2 (`probe`):** curated commands emitting `path:line:text` hits (0 tokens when 0 hits; targeted review otherwise).
   - **Tier 3 (LLM):** full file-coverage screening by two independent models on two providers.
3. **Proof beats opinion:** every `false` clause requires a verbatim quote verified in the exact git snapshot. Lone `false` claims and defects go to the other model's checker. A lone `true` cannot grant an A or B.
4. **Incremental pinning (`--since last`):** unchanged settled clauses carry forward at 0 tokens; edited failing files get a cheap `prior` recheck before full rescoring.
5. **Actionable outputs:** standalone interactive `report.html`, `report.md`, append-only `readings.jsonl` history, auto-grouped 1-PR fix batches, web-verified library swaps, and an optional `graphify` import digest (`graph_digest.py`).

## Model roles & configuration

Every model role is configurable via a single JSON file (`--config <path>`, `HEALTH_CONFIG`, or `~/.config/codebase-health-audit/config.json`) so you can plug in your own providers, model router, or quota tracker without editing the skill:

| Role | Config key | Purpose |
|---|---|---|
| Orchestrator (broad) | `orchestrator.broad` | Maps the repo, runs the cross-area broad read, and proposes new probes (supports a fallback list of buckets). |
| Orchestrator (incremental) | `orchestrator.incremental` | Runs incremental audits (`broad: no`) without paying for a broad read. |
| Fan-out runner | `runner` | Cheap state-machine delegate that calls `health.py next` and fans out parallel tasks. |
| Scorers (pair) | `scorers` | Named catalog of models; each run picks two on different providers (also used as cross-checkers). |
| Wheels researcher | `wheels` | One web-search agent that checks flagged 200+ line custom plumbing against maintained libraries. |
| Named profiles | `profiles` | Optional `--profile <name>` presets overriding scorers, runner, orchestrator, or `skipWheels`. |
| Quota hook | `quotaCommand` | Optional shell command returning `{"<bucket>": {"remainingPercent": 80, "blocked": false}}` for preflight checks. |

See [`skills/codebase-health-audit/config.example.json`](skills/codebase-health-audit/config.example.json).

## Common CLI commands

```bash
# Preview valid scorer pairs, estimates, and orchestrator target
python3 skills/codebase-health-audit/health.py suggest /path/to/repo

# Validate docs/health/map.json against tracked files
python3 skills/codebase-health-audit/health.py check /path/to/repo

# Start a run (incremental by default after baseline)
python3 skills/codebase-health-audit/health.py start /path/to/repo --pair claude,gemini

# Inspect latest grades or run history
python3 skills/codebase-health-audit/health.py state <repo-slug>
python3 skills/codebase-health-audit/health.py runs <repo-slug>

# Measure repeatability across two runs
python3 skills/codebase-health-audit/health.py compare <runA> <runB>
```

## Tests

Pure Python standard library (Python 3.10+):

```bash
python3 -m unittest discover -s skills/codebase-health-audit -p "*_test.py" -v
```
