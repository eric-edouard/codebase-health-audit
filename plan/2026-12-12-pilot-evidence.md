# Checker evidence after the pilot [PAUSED]

Created: 2026-12-12
Updated: 2026-12-12
Branch: audit/pilot-evidence
Thread: mcp:launch:a75aa2180cc3c817f2f4eb83bc6fd50c8d4708619e931475a8290bbab52226d4
Worktree: audit-pilot-evidence
PRs: stacked on #63

## Objective
Make partial checker evidence safe and cheaper. Replay the saved pilot without new model calls. Preserve accepted counterexamples and reject unsupported passes.

## Current state
All 24 dispatched claims received excerpts. Two confirmed failures and 22 explicit abstentions. Six other global checks lacked a full assignment. Reviews and landing held by owner.

## Decisions
- D1 (2026-12-12, owner) Separate engine and dashboard. Use saved data only.
- D2 (2026-12-12, agent) Apply the same scope rules to rebuttals and missing evidence. Keep the original proof for every new decision. Preserve legacy replay.
- D3 (2026-12-12, agent) Prioritize distinct cited passages within the existing budget. A shared source table saved only 1% on identical claims and was dropped.

## Open questions
How much uncertainty can better scope selection remove? Offline evidence cannot predict new model decisions.

## Milestones
- [x] D2 test direction, completeness, witness validation and saved proof.
- [x] D3 verify claim isolation and measure serialized size.
- [x] D1 replay the saved pilot and run local checks.

## Outcome
40 focused tests passed including private replay. Existing grades and B decisions were unchanged. On the 21 admissible claims, 92 of 92 eligible citations survived excerpting, previously 88. Another 21 citations came from already covered chunks. Three global disputes remain unresolved without complete inputs. Two batches remain. No claim of improved coverage or measured billing savings. Review and live validation remain on hold.

## Debt plan
Size: medium
Risk: strict (grade integrity)
Inventory: src/core/evidence.ts:85, src/core/merge.ts:92, src/engine/checker-context.ts:9, src/engine/scoring.ts:343.
Shape: one admissibility rule, one proof format for new rulings and a bounded citation-first excerpt selector.
Deletes: asymmetric excerpt permissions and the first-citation-only shortcut.
State: existing settlement file accepts legacy boolean rulings. No new persistent store.
Net lines: estimate +110 / -20.
