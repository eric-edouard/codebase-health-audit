# Audit reliability [DONE]
Created: 2026-12-12
Updated: 2026-12-12
Branch: audit/settlement
Thread: mcp:launch:a75aa2180cc3c817f2f4eb83bc6fd50c8d4708619e931475a8290bbab52226d4
Worktree: codebase-health-audit
PRs: #59, #61

## Objective
Improve evidence reliability, coverage and speed without weakening verification.

## Current state
Plan review incorporated. PR 1 merged with all three corrections and 78 passing tests. Settlement and reporting implemented. Sixteen incremental tests passed and private workspace alias replay recovered 84/84.

## Decisions
- D01 · 2026-12-12 · Owner. Batch closely related work and defer the full audit.
- D02 · 2026-12-12 · Agent. Follow the independent plan review corrections below. Defer design #57, keep stable result fields for it.
- D03 · 2026-12-12 · Agent. For large globals first try the complete scoped source with just the relevant questions. If it cannot fit, report the gap instead of asking the same impossible question in every chunk.

- D04 · 2026-12-12 · Agent. Existing grid documentation promised metadata-only probes. Require explicit CLI opt-in in addition to supplied-map trust to avoid executing previously inert commands. Browser launches keep probes disabled.
- D05 · 2026-12-12 · Agent. Snapshot import replay matched the reference pair count (7,320) and recovered all 84 workspace references. Preserve 28 unresolved references as gaps.

- D06 · 2026-12-12 · Agent. Pre-push reproduced a pre-existing Biome failure on the three saved HTML mock-ups. Reuse only the three exact snapshot exclusions from #58. Keep production lint unchanged.

- D07 · 2026-12-12 · Agent, Opus review. Preserve valid tool-specific finding exits. Return measurements and split gaps as values (#45), correct split guidance. Remove redundant global fallback in PR 2 (#60).

- D08 · 2026-12-12 · Agent. Retain the legacy counted field for archived boards (#23), centralize totals. Separate a supported B decision from the observed exact grade. Keep global completeness validation for single-packet checker claims. Missing evidence is routed separately and balanced. One targeted repair within three attempts maximum.

- D09 · 2026-12-12 · Agent. Replace split-global settlement with an invariant guard. Drop unqualified historical pass deltas from exports. Compare only current, supported letters with matching hashes. Reuse one test-path rule, keeping declaration files separately excluded for workspace checks.

- D10 · 2026-12-12 · Agent, Opus review. Include stale and single-source A grades in suggested reruns until an A is supported. Use the same rule in exports. Share the passing rule, neutral chip styling and single-source grade terminology.

## Open questions
None for this change.

## Outcome
Local fixtures cover both changes. The private replay reproduced 406 slot records, 932 checks and 209 grades. Applying the new scheduler to archived claim metadata retained all 20 recorded rulings in 13 batches after balancing, down from 36. This simulation assumes nonempty excerpts and unchanged model decisions. No live audit or pilot. See [remaining gaps](../GAPS.md).

## Milestones
Use private fixture replay and unit/integration tests only. No live audit, provider pilot, publishing of run data or dashboard redesign. Preserve the existing Fallow integration. See design issue #57 for subsequent UI work.

- [x] PR 1 (D01-D03) · Reproducible evidence and dispatch. Blocked by: none. Snapshot, static tools/parsers, graph, map schemas, prompts and engine tests. Remove borrowed node_modules. Run configured setup before tools, never execute generated map commands. Deduplicate supplied-map commands, guard new probe execution by explicit trust, pass bounded diagnostic facts only as hints. Fail closed on malformed reports, unavailable tools, invalid measurements and binary input. Record snapshot, rules, tool state, assignments and input provenance. Use workspace-aware syntax for imports, distinguish type/test from runtime, use Babel 7 with workspace manifests for import facts, defer unbound predicates to GAPS.md. Plan whole-scope evidence before dispatch. No guessing quantifiers from English, inferring global truth by vote or dropping all/any witnesses.
- [x] PR 2 (D01-D03) · Settlement, efficiency and reporting. Blocked by: PR 1. Engine scoring, checker, coverage, lineage, CLI, UI, exports, docs/skill and fixture tests. Reject impossible rulings before repacking, recover omitted assignments only, retain valid answers, use exact cache keys and invalidate conservatively. Distinguish B threshold, exact grade, proof, gaps and freshness, including carry-over and optional Broad Read. Preserve selected scopes and original denominator. Add offline replay tests, permanent GAPS.md, deterministic-only workflow and limitations. No rewrite of Life rubric, graph database, change of providers, target claims or paid validation.
- [x] Verify both layers together on synthetic mutations and archived evidence. No full audit.

## Plan review corrections
- Reuse supplied map trust only. Setup once before tools (120s), fail closed on timeout, no borrowed dependencies even for auto maps. Probes share the measurement pool (4, 60s default probe, existing slow measurements 600s). No auto-generated commands. Preserve scoped source for unresolved global reasoning, with explicit gaps for oversized scopes and no speculative predicates. Use exact cache invalidation only.
- PR 1 fixtures include empty and wrapped Fallow output, binary inputs, command deduplication, generated commands (#29), command planning without answer mutation (#45), and workspace import mutations. Private reference comparison includes 84 alias pairs.
- PR 2 fixtures include omitted assignments (#28), admissible missing evidence (#46), shared denominator (#23), freshness and mutation checks. Private opt-in replay baseline 209 criteria / 508 unresolved / 20 rulings, 36 to 14 eligible batches before rebalancing. No private input in CI.
- Leave #58 untouched. Keep installed skill mirrors outside the engine checkout unchanged.

## Debt plan
Size: big
Risk: strict (trusted repository commands and evidence integrity)
Signed: codex/gpt-6.3-astra (effort: medium), thread: Investigate Life audit coverage across all archived schemas (mcp:launch:a75aa2180cc3c817f2f4eb83bc6fd50c8d4708619e931475a8290bbab52226d4)
Inventory: rg probe|measured|staticRule|global src/core/schemas.ts:43, src/engine/inputs.ts:100. Read src/engine/pipeline.ts:352-411, static-clauses.ts:25-145, scoring.ts:109-215,343-392, checker-context.ts:18, src/core/evidence.ts:39, src/git/snapshot.ts:100. Verify downstream readers with rg before edits.
Shape: one scoped facts path, one verifier for admissibility and rulings, one derived coverage view. Keep legacy boards readable.
State: per-run manifest and scoped evidence in existing local store. Cache only immutable matching inputs. No new service.
Deletes: dependency symlink, permissive report defaults, redundant checker jobs, duplicate pass calculations and ambiguous status labels.
Behavior: setup failures cannot certify tool results. Oversize global judgments require a complete route or explicit gap. Single-sided support cannot certify passing. No fabricated answers from skipped work. Keep costs visible on repairs.
Net lines: expected +1500 / -350 across two cohesive PRs including tests. Split at a module boundary if required.
