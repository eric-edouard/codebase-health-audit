# Visual pass: codebase-health-audit UI

Keep the merged live/report flow and every muting behavior; polish only.

## Milestone 1: tokens and type
- [x] Cool neutral ramp (overrides `stone`), semantic `good` / `warn` / `bad` / `live` scales; no borders
- [x] Schibsted Grotesk (bundled, works offline), tabular numerals; mono only for code, SHAs, quotes
- [x] Grade ramp: A/B teal, C/D/E ochre to rust by lightness, `?` for not assessed, confirmed-defect mark
- [x] Sentence-case section labels instead of tracked all-caps

## Milestone 2: matrix and motion
- [x] One shared `GradeTile` for live and report cells (keeps grade + clause dots, carried muting, fresh ring)
- [x] Compact heatmap: sticky area column and angle header, half-screen friendly
- [x] Cell tile morphs into its modal (View Transitions API), screens cross-fade with blur
- [x] Live cells: shimmer while scoring, settle animation when graded; progress bar eases into indeterminate
- [x] Discovery and configure entrances stagger in; large start button
- [x] Reduced motion respected

## Milestone 3: run history
- [x] Score timeline under the title replaces the run dropdown (dot per run, height = passing ratio)

## Debt plan
Track: default
Signed: anthropic/claude-opus-5-5, thread: design pass (child of b25a9e67)
Inventory: ui/src only (index.css, styles.ts, App, 7 components)
Shape: tokens live in index.css `@theme`; one GradeTile replaces two duplicated cell renderers; one `transition()` helper drives all motion
State: hovered run in RunTimeline (local)
Deletes: duplicated cell markup in ReaderView/LiveRunView, CELL_STATE_STYLE color soup, run `<select>`
Behavior: settled live cells now show their grade color instead of a flat green; run picker becomes the timeline
Net lines: roughly +150 / -120
