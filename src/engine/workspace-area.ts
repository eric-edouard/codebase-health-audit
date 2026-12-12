import type { Criterion, HealthMap } from "../core/schemas";

export const WORKSPACE_AREA = "workspace";

const WORKSPACE_SCOPE = [
  "package.json",
  "**/package.json",
  "tsconfig*.json",
  "**/tsconfig*.json",
  "scripts/gen/fallowrc.*",
  "biome.json",
  ".fallowrc.json",
  ".githooks/**",
  ".github/workflows/**",
  "AGENTS.md",
  "docs/architecture.md",
];

const WORKSPACE_CRITERIA: readonly Criterion[] = [
  {
    id: "workspace-structure",
    area: "workspace",
    angle: "structure",
    question: "Is the repository's folder structure, layer config, and top-level layout clean and enforced?",
    labels: {
      A: "Crisp enforced layout",
      B: "Clear top-level structure",
      C: "Loose boundaries",
      D: "Cluttered root",
      E: "Tangled repo",
    },
    checks: [
      {
        id: "no-boundary-violation",
        mode: "all",
        grade: "D",
        ask: "Zero layer boundary violations across the repository.",
        staticRule: "boundary-violation",
      },
      {
        id: "clear-source-roots",
        mode: "global",
        grade: "C",
        ask: "Source code, tests, docs, and config live in distinct, predictable top-level directories.",
      },
      {
        id: "enforced-layer-config",
        mode: "global",
        grade: "B",
        ask: "Architectural zones or module boundaries are explicitly configured and documented.",
      },
      {
        id: "zero-root-clutter",
        mode: "all",
        grade: "A",
        ask: "Zero stray scripts, orphaned configs, or unowned sub-apps outside the documented architecture.",
      },
    ],
  },
  {
    id: "workspace-gating",
    area: "workspace",
    angle: "gating",
    question:
      "Do automated lint, typecheck, build, and test gates cover every source package and run automatically?",
    labels: {
      A: "Full enforced coverage",
      B: "Core packages gated",
      C: "Partial coverage",
      D: "Unchecked packages",
      E: "No gates",
    },
    checks: [
      {
        id: "all-roots-covered",
        mode: "global",
        grade: "D",
        ask: "Every tracked source root (including UI/sub-apps) is covered by lint and typecheck.",
        staticRule: "gating-coverage",
      },
      {
        id: "gates-enforced",
        mode: "any",
        grade: "C",
        ask: "CI workflows or git hooks enforce the check script automatically.",
        staticRule: "gating-enforcement",
      },
      {
        id: "single-check-entrypoint",
        mode: "any",
        grade: "B",
        ask: "One repo-wide check script runs lint, typecheck, and tests together.",
      },
      {
        id: "build-and-deadcode-gated",
        mode: "global",
        grade: "A",
        ask: "The check gate also verifies production builds (including UI bundles) and dead-code/duplication checks.",
      },
    ],
  },
  {
    id: "workspace-reuse",
    area: "workspace",
    angle: "reuse",
    question:
      "Does the repository maintain a single source of truth for shared types, schemas, and rules across areas?",
    labels: {
      A: "Zero cross-area duplication",
      B: "Minimal overlap",
      C: "Repeated helpers",
      D: "Hand-mirrored types",
      E: "Copy-pasted layers",
    },
    checks: [
      {
        id: "no-duplicate-types",
        mode: "all",
        grade: "D",
        ask: "Zero types or schemas hand-mirrored across separate source roots.",
        staticRule: "duplicate-type",
      },
      {
        id: "no-code-clones",
        mode: "all",
        grade: "C",
        ask: "Zero copy-pasted code blocks detected across files.",
        staticRule: "duplicate",
      },
      {
        id: "shared-domain-rules",
        mode: "global",
        grade: "B",
        ask: "Business and validation rules live in one canonical layer rather than being re-implemented across CLI, server, and UI.",
      },
      {
        id: "zero-config-drift",
        mode: "global",
        grade: "A",
        ask: "Every cross-area contract (API shapes, status enums, model/feature rules) is imported from a single shared definition.",
      },
    ],
  },
  {
    id: "workspace-simplicity",
    area: "workspace",
    angle: "simplicity",
    question:
      "Is the repository free of dead legacy fallbacks, hardcoded stale catalogs, and unnecessary plumbing?",
    labels: {
      A: "Lean, zero-cruft repo",
      B: "Mostly lean",
      C: "Lingering legacy paths",
      D: "Stale catalogs/fallbacks",
      E: "Bloated cruft",
    },
    checks: [
      {
        id: "no-unused-files",
        mode: "all",
        grade: "D",
        ask: "Zero unused tracked files across the repository.",
        staticRule: "unused-file",
      },
      {
        id: "no-unused-exports",
        mode: "all",
        grade: "C",
        ask: "Zero unused exports across the repository.",
        staticRule: "unused-export",
      },
      {
        id: "no-legacy-fallbacks",
        mode: "all",
        grade: "B",
        ask: "Replaced formats and deprecated code paths are deleted rather than kept alongside their replacements.",
      },
      {
        id: "zero-stale-hardcodes",
        mode: "all",
        grade: "A",
        ask: "No hardcoded catalogs, placeholder shims, or redundant config layers remain anywhere in the repo.",
      },
    ],
  },
];

/** Ensure every HealthMap includes the global `workspace` area covering repo-wide structure, gating, reuse, and simplicity. */
export function ensureWorkspaceArea(map: HealthMap): HealthMap {
  if (map.areas.some((a) => a.key === WORKSPACE_AREA)) return map;
  return {
    ...map,
    areas: [
      {
        key: WORKSPACE_AREA,
        kinds: ["workspace"],
        scope: [...WORKSPACE_SCOPE],
        owns: [
          "Folder structure",
          "Global gating & CI/hooks",
          "Cross-area single source of truth",
          "Repo-wide simplicity",
        ],
      },
      ...map.areas,
    ],
    criteria: [...WORKSPACE_CRITERIA, ...map.criteria],
  };
}
