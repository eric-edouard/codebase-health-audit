# Match dashboard selection to the planner [REVIEWING]
Created: 2026-12-12
Updated: 2026-12-12
Branch: audit/discovery-scope
Thread: mcp:launch:a75aa2180cc3c817f2f4eb83bc6fd50c8d4708619e931475a8290bbab52226d4
Worktree: audit-pilot-evidence

## Objective
Count explicit review scopes as selected in setup. Keep unmatched ordinary scopes excluded.
## Current state
Setup now reports the same 98 selections as the offline planner. Before this fix it reported 85.
## Decisions
D1 2026-12-12 agent. Read the planner's exclusion list. A missing required source blocks evidence later.
## Milestones
- [x] D1 Test both routes and verify the delivered selection offline.
## Debt plan
Remove the independent exclusion rule from the server. No scoring or stored data changes.
