# Checker evidence after the pilot [IMPLEMENTING]

Created: 2026-12-12
Updated: 2026-12-12
Branch: audit/pilot-evidence
Thread: mcp:launch:a75aa2180cc3c817f2f4eb83bc6fd50c8d4708619e931475a8290bbab52226d4
Worktree: audit-pilot-evidence
PRs: #65 on #63, Life scope draft on #3099

## Objective
Make partial checker evidence safe and cheaper. Replay the saved pilot without new model calls. Preserve accepted counterexamples and reject unsupported passes.

## Current state
All 24 dispatched claims received excerpts. Two confirmed failures and 22 explicit abstentions. Six other global checks lacked a full assignment. Reviews and landing held by owner.

## Decisions
- D1 (2026-12-12, owner) Separate engine and dashboard. Use saved data only.
- D2 (2026-12-12, agent) Apply the same scope rules to rebuttals and missing evidence. Keep the original proof for every new decision. Preserve legacy replay.
- D3 (2026-12-12, agent) Prioritize distinct cited passages within the existing budget. A shared source table saved only 1% on identical claims and was dropped.

- D4 (2026-12-12, owner) Exhaust offline improvements before spending. Bind related questions to complete required sources, including owners outside area globs. Preserve the selected denominator, checks and modes. No widening of generated-map permissions.

- D5 (2026-12-12, owner) Use Astra 6.3 for scoring and Broad Read and Gemini for the second score. Keep Claude out. At most five full runs. Validate transport with synthetic inputs, verify the pair on a bounded pilot and gate wider use on quality and quota.

## Open questions
How much uncertainty can better scope selection remove? Offline evidence cannot predict new model decisions.

## Milestones
- [x] D2 test direction, completeness, witness validation and saved proof.
- [x] D3 verify claim isolation and measure serialized size.
- [x] D1 replay the saved pilot and run local checks.

- [x] D4 prove missing, excluded and renamed inputs remain gaps. Repack the pilot and full selection against saved findings. Check assignments, cost estimates and completeness.

- [x] D5 test isolated provider transports, complete score summaries, model pins and usage. Compare against saved evidence and stop when another run cannot answer a new question.

## Live validation on the frozen 22

D5 supersedes the earlier live hold for the authorized model pair. No publication or merge. The first attempt was stopped after detecting silent clipping and a misclassified Codex startup notice. Its usage is incomplete. An isolated marker test recovered 5 of 13 markers in one long message and 13 of 13 when sent in parts. File-only authentication was verified after a temporary profile triggered a desktop credential dialog.

Both complete pilots used Astra for scoring and Broad Read and Gemini for scoring. All ten scorer jobs and Broad Read completed in each. The first produced 18 supported threshold decisions and 20 letters in 499 seconds. The second produced 20 supported decisions (10 met, 10 below), 21 letters (19 independently supported) and two unresolved disputes in 493 seconds. Model-rate estimates were $8.52 and $9.35. Different prompts, verifier outcomes and checker rules prevent a causal comparison.

On the second pilot, removing checker judgments in replay leaves 11 decisions and 12 letters. A separate targeted check with the original executable assertion recovered one more supported decision. Replaying that proof produces 21 supported decisions and 21 letters, 20 independently supported. This reaches the numeric gates only in replay. It is not an end-to-end acceptance pass. Do not change the archived scoreboards. Four synthetic branches checked by both providers gave eight correct decisions. One threshold reversed across pilots and seven settled check answers changed. The 98-criterion plan has 79 packets per scorer and 17 A-only blockers across 15 criteria. Full-scale runtime, cost and correctness remain open. Next verify a fresh holdout under the same decision rules, include dependency lifecycle fixtures and investigate the relay logging boundary.

## Earlier offline outcome
41 focused tests passed including private replay. Existing grades and B decisions were unchanged. On the 21 admissible claims, 92 of 92 eligible citations survived excerpting, previously 88. Another 21 citations came from already covered chunks. Three global disputes remain unresolved without complete inputs. Two batches remain. No claim of improved coverage or measured billing savings. Review and live validation remain on hold.

At 150k per packet the 22-criterion fixture moves from 38 split questions to zero, six blocked to zero, and 676,408 to 469,533 estimated input tokens per scorer. Across the full 98, 246 split questions become 194. Blocked checks drop from 34 to 17, all at A, with 79 packets instead of 72. Estimated input rises from 8,094,501 to 8,390,266 per scorer. No measured billing or grade improvement. The 15 criteria affected by A-only gaps can still receive lower grades.

## Debt plan
Size: medium
Risk: strict (grade integrity)
Inventory: src/core/evidence.ts:85, src/core/merge.ts:92, src/engine/checker-context.ts:9, src/engine/scoring.ts:343.
Shape: one admissibility rule, one proof format for new rulings and a bounded citation-first excerpt selector.
Deletes: asymmetric excerpt permissions and the first-citation-only shortcut.
State: existing settlement file accepts legacy boolean rulings. No new persistent store.
Inputs: one resolver for per-check and criterion scopes, diagnostics for missing globs and filtered paths, evidence-v5 invalidates prior carry-forward.
Net lines: estimate +300 / -65.
