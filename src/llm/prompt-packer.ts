import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { testFile } from "../core/quotes";
import type { ProbeEvidence } from "../core/schemas";
import { type Criterion, checkMode, DEFAULT_MAX_CHUNK_TOKENS, type StaticFinding } from "../core/schemas";

interface PackedPrompt {
  chunkId: string;
  fileCount: number;
  approxTokens: number;
  prompt: string;
  retryPrompt: (ids: Set<string>) => string;
}

function formatOutputTemplate(areaKey: string): string {
  return JSON.stringify(
    {
      area: areaKey,
      grades: [
        {
          id: "<criterion.id>",
          checks: { "<check.id>": true },
          rows: [
            {
              file: "relative/path/to/file.ts",
              verdict: "fine | problem",
              clause: "<check.id (required when verdict is problem)>",
              text: "<exact verbatim code line from the file (required when verdict is problem)>",
            },
          ],
          why: "1-2 sentence justification grounded in the embedded files",
          fix: "concrete 1-line fix if any check is false, else empty string",
        },
      ],
      defects: [
        {
          criterion: "<criterion.id>",
          harm: "concrete bug/risk description",
          file: "relative/path/to/file.ts",
          text: "<exact verbatim code line>",
        },
      ],
      cuts: [
        {
          tag: "delete | yagni | shrink | native | stdlib | library",
          what: "over-engineered abstraction, dead code, or homemade helper to cut",
          replacement: "nothing, exact stdlib/native API, shorter form, or maintained library name",
          paths: ["relative/path.ts"],
          estimatedLines: 40,
          estimatedDeps: 0,
        },
      ],
    },
    null,
    2,
  );
}

/**
 * Force-feed full source files + relevant static-dossier findings directly into the scorer prompt
 * so scorers never waste 5–19 minutes hunting files via sequential tool calls.
 */
export async function packForceFedPrompt(opts: {
  repoDir: string;
  chunkId: string;
  files: readonly string[];
  criteria: readonly Criterion[];
  staticFindings: readonly StaticFinding[];
  extraContext?: string;
  probes?: ProbeEvidence;
  includeAllStaticFindings?: boolean;
  maxTokens?: number;
}): Promise<PackedPrompt> {
  const maxTokens = opts.maxTokens ?? DEFAULT_MAX_CHUNK_TOKENS;
  const maxChars = maxTokens * 4;
  const fileSet = new Set(opts.files);
  const relevantStatic = opts.includeAllStaticFindings
    ? opts.staticFindings
    : opts.staticFindings.filter((f) => fileSet.has(f.file));

  const areaKey = opts.criteria[0]?.area ?? opts.chunkId.split("#")[0] ?? opts.chunkId;
  // The stable source prefix goes before the angle-specific rubric and findings, for provider caching.
  const head = [
    "# Codebase Health Audit",
    "Separate production sources from tests. Never attribute a test-only import to the implementation. Check for worker delegation before alleging blocking work. Combine complementary assertions across tests. Return null when another chunk could change a conclusion and record local evidence.",
    "Use only embedded files. No tools. Return each criterion and every check, using null for insufficient evidence. For all, true requires checking every relevant file here. For any, true requires a matching fine row with clause and verbatim text. For tests, cite the executable assertion or call, not the test title or a comment. Avoid quoting credentials or redacted text. For every global true, include a separate fine row with that exact clause id and verbatim source text. A yes without its own matching row is discarded. Global questions have their entire assigned source scope. Provide matching fine or problem rows with clause and text. For any, false requires examining all relevant inputs here. Never infer existence from silence. Every false needs a matching problem row and verbatim text. Use [] for empty defects and cuts.",
    "",
    "## Required JSON Output Format (return ONLY valid JSON, no markdown prose)",
    formatOutputTemplate(areaKey),
  ];
  const rubric = JSON.stringify(
    opts.criteria.map((c) => ({
      id: c.id,
      angle: c.angle,
      question: c.question,
      checks: c.checks?.map(({ id, ask, mode }) => ({
        id,
        ask,
        mode: checkMode({ mode }),
        probe: opts.probes?.[`${c.id}|${id}`],
      })),
    })),
    null,
    2,
  );
  const tail = [
    `Chunk: ${opts.chunkId}`,
    "",
    "## Criteria to score",
    "Probe status and diagnostic locations are leads only. Never infer compliance or failure from command status. Verify against embedded sources.",
    rubric,
  ];

  if (opts.extraContext?.trim()) {
    const maxExtraChars = Math.min(24_000, Math.max(2_000, Math.floor(maxTokens * 0.25) * 4));
    tail.push(
      "",
      opts.extraContext.trim().slice(0, maxExtraChars),
      opts.extraContext.length > maxExtraChars ? "[workspace summary sampled]" : "",
    );
  }

  if (relevantStatic.length > 0) {
    tail.push(
      "",
      "## Static Engine Findings (already detected deterministically — use as X-ray pointers)",
      `Showing up to 100 of ${relevantStatic.length} findings`,
      JSON.stringify(relevantStatic.slice(0, 100)),
    );
  }

  const sources = ["", "## Embedded Source Files"];
  let usedChars = [...head, ...sources, ...tail].join("\n").length;
  let included = 0;

  for (const rel of opts.files) {
    const content = await readFile(join(opts.repoDir, rel), "utf8");
    const block = `\n### FILE: ${rel}\n${testFile.test(rel) ? "Test evidence only\n" : ""}\`\`\`\n${content}\n\`\`\``;
    if (usedChars + 1 + block.length > maxChars && included > 0) break;
    sources.push(block);
    usedChars += 1 + block.length;
    included++;
  }

  const prefix = `${[...head, ...sources].join("\n")}\n`;
  const prompt = prefix + tail.join("\n");
  const retryPrompt = (ids: Set<string>) => {
    const subset = JSON.parse(rubric).filter((c: { id: string }) => ids.has(c.id));
    return prefix + tail.map((line) => (line === rubric ? JSON.stringify(subset, null, 2) : line)).join("\n");
  };

  return {
    chunkId: opts.chunkId,
    fileCount: included,
    approxTokens: Math.ceil(prompt.length / 4),
    prompt,
    retryPrompt,
  };
}
