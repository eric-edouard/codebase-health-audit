# Offline evidence repairs [PAUSED]
Created: 2026-12-12
Updated: 2026-12-12
Branch: audit/offline-evidence
Thread: mcp:launch:a75aa2180cc3c817f2f4eb83bc6fd50c8d4708619e931475a8290bbab52226d4
Worktree: audit-offline-evidence
PRs: draft branches audit/offline-evidence and audit/life-evidence

## Objective
Repair package resolution, cache invalidation, timed native hints, stale measurements and oversized questions. Validate without any model calls.

## Current state
Drafts prepared. Independent review, landing and post-merge verification are on hold.

## Decisions
- D01 · 2026-12-12 · Owner. Drafts only. Hold all model calls, including independent reviews. No merge or publication of audit results.
- D02 · 2026-12-12 · Agent. Use literal manifest exports and distinguish runtime from type and test edges. Hash dependency configuration before source filtering. No speculative resolution of conditional exports.
- D03 · 2026-12-12 · Agent. Require passing live gates before numeric baselines. Share identical commands and allow explicit long native probes. Only supplied maps may execute commands.
- D04 · 2026-12-12 · Agent. Route only explicitly declared evidence. Preserve missing evidence and full-scope requirements. No implicit conversion based on wording, file ranking or excerpt votes.

## Open questions
Independent adjudication and model performance remain untested.

## Milestones
- [x] D02 · Check exports against an independent resolver, type and runtime imports, lock mutation.
- [x] D03 · Verify live gate rejects stale counter, probe deduplication and timeouts.
- [x] D04 · Run offline prompt planning, compare all check IDs, known witnesses and outstanding gaps.

## Outcome
Independent import comparison matched 14,086 pairs. The cached zero no longer survived an 801-line mutation. A single cold Periphery command completed in 199 seconds. Five folder checks and six joint reviews reduced 306 blocked checks to 295. The planner accounted for 932 checks plus six standalone measurements, with no scoring or publication. Review the remaining gaps before spending on a run.

## Debt plan
Size: big
Risk: strict (repository commands and grade integrity)
Signed: codex/gpt-6.3-astra (effort: medium), thread: mcp:launch:a75aa2180cc3c817f2f4eb83bc6fd50c8d4708619e931475a8290bbab52226d4
Inventory: src/graph/edges.ts:121, src/engine/inputs.ts:49, src/engine/static-clauses.ts:98, src/engine/pipeline-chunks.ts:38, src/core/schemas.ts:36. Trace callers and saved evidence.
Shape: one resolver, command pool and explicit map bindings. Keep the existing proof rules.
State: snapshot inputs, local results and per-question routes. No new service.
Deletes: implicit path guesses for exported packages, repeated native builds and unverified measurements.
Behavior: unknown stays unknown. No publication or model calls in offline tests.
Net lines: estimate +500 / -90 across two drafts.
