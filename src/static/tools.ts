import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { scopeFindings } from "../core/batches";
import type { PonytailMarker, StaticDossier, StaticFinding, StaticToolRun } from "../core/schemas";
import { runCommand, runPool } from "./exec";
import {
  detectLanguages,
  extractJsonFromText,
  parseBiomeFindings,
  parseFallowFindings,
  parseOxlintFindings,
} from "./parsers";
import {
  parseFallowDupesFindings,
  parseRuffFindings,
  parseSwiftLintFindings,
  validateToolJsonSchema,
} from "./parsers-extra";
import { runWorkspaceStaticChecks } from "./workspace";

interface ToolSpec {
  name: string;
  languages: readonly string[];
  command: (repo: string) => readonly string[];
  parse: (stdout: string, repoDir: string) => StaticFinding[];
  timeoutMs?: number;
}

const TOOL_SPECS: readonly ToolSpec[] = [
  {
    name: "biome",
    languages: ["typescript"],
    command: () => ["bunx", "@biomejs/biome", "lint", "--reporter=json", "."],
    parse: parseBiomeFindings,
    timeoutMs: 30_000,
  },
  {
    name: "fallow",
    languages: ["typescript"],
    command: () => ["bunx", "fallow", "dead-code", "--format", "json"],
    parse: (stdout) => parseFallowFindings(stdout),
    timeoutMs: 30_000,
  },
  {
    name: "fallow-dupes",
    languages: ["typescript"],
    command: () => ["bunx", "fallow", "dupes", "--format", "json"],
    parse: (stdout) => parseFallowDupesFindings(stdout),
    timeoutMs: 30_000,
  },
  {
    name: "oxlint",
    languages: ["typescript"],
    command: () => ["bunx", "oxlint", "--format", "json", "."],
    parse: (stdout) => parseOxlintFindings(stdout),
    timeoutMs: 30_000,
  },
  {
    name: "swiftlint",
    languages: ["swift"],
    command: () => ["swiftlint", "lint", "--no-cache", "--reporter", "json", "--quiet"],
    parse: (stdout) => parseSwiftLintFindings(stdout),
    timeoutMs: 45_000,
  },
  {
    name: "ruff",
    languages: ["python"],
    command: () => ["uvx", "ruff", "check", "--no-cache", "--output-format", "json", "."],
    parse: (stdout) => parseRuffFindings(stdout),
    timeoutMs: 30_000,
  },
];

interface StaticEngineCallbacks {
  onToolStart?: (tool: string, command: string) => void;
  onToolDone?: (run: StaticToolRun, sampleFindings: string[]) => void;
}

const PONYTAIL_MARKER_RE = /^\s*(?:#|\/\/)\s*ponytail:\s*(.+)/i;
const PONYTAIL_TRIGGER_RE = /\b(?:if|when|once|until)\b|upgrade:|ceiling:/i;

/** Deterministic zero-token harvester for `ponytail:` simplification/debt comments. */
async function scanPonytailMarkers(
  repoDir: string,
  trackedFiles: readonly string[],
): Promise<PonytailMarker[]> {
  const markers: PonytailMarker[] = [];
  for (const rel of trackedFiles) {
    let text: string;
    try {
      text = await readFile(join(repoDir, rel), "utf8");
    } catch {
      continue;
    }
    if (!text.toLowerCase().includes("ponytail:")) continue;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i]?.match(PONYTAIL_MARKER_RE);
      if (m?.[1]) {
        const note = m[1].trim();
        markers.push({ file: rel, line: i + 1, note, hasTrigger: PONYTAIL_TRIGGER_RE.test(note) });
      }
    }
  }
  return markers;
}

// Call only after report validation. Fallow also counts categories outside our four rules.
export function validToolExit(tool: string, code: number | null, findings: number) {
  if (code === 0) return true;
  if (tool === "swiftlint") return code === 2 && findings > 0;
  return code === 1 && (tool === "fallow" || findings > 0);
}
function parseToolJson(
  spec: ToolSpec,
  stdout: string,
  repoDir: string,
): { parsed: StaticFinding[]; parseError: string | null } {
  try {
    const raw = extractJsonFromText(stdout);
    const valid = validateToolJsonSchema(spec.name, raw);
    if (!valid.ok) return { parsed: [], parseError: valid.error };
    const parsed = spec.parse(stdout, repoDir);
    if (
      (spec.name === "biome" || spec.name === "oxlint") &&
      parsed.length !== (raw as { diagnostics: unknown[] }).diagnostics.length
    )
      return { parsed: [], parseError: "Unlocated tool diagnostic" };
    return { parsed, parseError: null };
  } catch (err) {
    return { parsed: [], parseError: err instanceof Error ? err.message : "unparseable JSON output" };
  }
}

/**
 * Run all applicable ephemeral static tools in parallel against a snapshot directory.
 * Zero global installs, zero writes to the target repo.
 */
export async function runStaticEngine(
  repoDir: string,
  trackedFiles: readonly string[],
  callbacks: StaticEngineCallbacks = {},
  exclude: readonly string[] = [],
): Promise<StaticDossier> {
  const languages = detectLanguages(trackedFiles);
  const findings: StaticFinding[] = [];

  const runs = await runPool(TOOL_SPECS, 4, async (spec): Promise<StaticToolRun> => {
    const applies = spec.languages.some((l) => languages.includes(l));
    if (!applies) {
      const skipped: StaticToolRun = {
        tool: spec.name,
        status: "skipped",
        durationMs: 0,
        findingCount: 0,
        reason: `no ${spec.languages.join("/")} files`,
      };
      callbacks.onToolDone?.(skipped, []);
      return skipped;
    }

    const argv = spec.command(repoDir);
    const bin = argv[0] ?? "";
    if (!Bun.which(bin)) {
      const skipped: StaticToolRun = {
        tool: spec.name,
        status: "skipped",
        durationMs: 0,
        findingCount: 0,
        reason: `${bin} not available`,
      };
      callbacks.onToolDone?.(skipped, []);
      return skipped;
    }

    callbacks.onToolStart?.(spec.name, argv.join(" "));
    const res = await runCommand(argv, { cwd: repoDir, timeoutMs: spec.timeoutMs ?? 30_000 });
    const { parsed: raw, parseError } = parseToolJson(spec, res.stdout, repoDir);
    const parsed = scopeFindings(raw, repoDir, exclude);

    const failed = res.timedOut || parseError !== null || !validToolExit(spec.name, res.exitCode, raw.length);
    if (!failed) findings.push(...parsed);
    const reason = parseError ?? (res.stderr.trim().slice(0, 2_000) || `exit ${res.exitCode}`);
    const summary: StaticToolRun = {
      tool: spec.name,
      status: failed ? "failed" : "done",
      durationMs: res.durationMs,
      findingCount: parsed.length,
      ...(failed ? { reason } : {}),
    };
    const samples = parsed.slice(0, 3).map((f) => `${f.file}:${f.line} [${f.rule}] ${f.message}`);
    callbacks.onToolDone?.(summary, samples);
    return summary;
  });

  const tGate = Date.now();
  callbacks.onToolStart?.("gating", "built-in workspace gating & duplicate-type scan");
  const gatingFindings = await runWorkspaceStaticChecks(repoDir, trackedFiles);
  findings.push(...gatingFindings);
  const gatingRun: StaticToolRun = {
    tool: "gating",
    status: "done",
    durationMs: Date.now() - tGate,
    findingCount: gatingFindings.length,
  };
  callbacks.onToolDone?.(
    gatingRun,
    gatingFindings.slice(0, 3).map((f) => `${f.file}:${f.line} [${f.rule}] ${f.message}`),
  );

  const markers = await scanPonytailMarkers(repoDir, trackedFiles);

  return {
    generatedAt: new Date().toISOString(),
    languages,
    tools: [...runs, gatingRun],
    findings: findings.sort(
      (a, b) =>
        a.file.localeCompare(b.file) ||
        a.line - b.line ||
        a.tool.localeCompare(b.tool) ||
        a.rule.localeCompare(b.rule) ||
        a.message.localeCompare(b.message),
    ),
    markers,
  };
}
