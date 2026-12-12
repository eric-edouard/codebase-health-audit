import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Criterion, DEFAULT_MAX_CHUNK_TOKENS, type StaticFinding } from "../core/schemas";

interface PackedPrompt {
  chunkId: string;
  fileCount: number;
  approxTokens: number;
  prompt: string;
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
  const sections: string[] = [
    `# Codebase Health Audit — Area Chunk: ${opts.chunkId}`,
    "All source files for this chunk are embedded below. Do NOT run shell commands or search tools; judge directly from the embedded code and quote verbatim. For split areas, judge each clause strictly against the files embedded in THIS chunk: answer true when no file here violates the clause — the engine merges all chunks with AND so any violation in another chunk will fail it.",
    "",
    "## Required JSON Output Format (return ONLY valid JSON, no markdown prose)",
    formatOutputTemplate(areaKey),
    'Use empty arrays [] for defects or cuts when none apply. If a criterion has no relevant files in this chunk, omit it from grades. For every criterion you include, answer EVERY check ID in `checks` (true or false — never omit a check key), and include a matching `rows` entry (`verdict: "problem"`, `clause: "<check.id>"`, verbatim `text`) for EVERY `false` check or it will be discarded. Every defect MUST have criterion, harm, file, and text. For cuts, use estimatedDeps < 0 when removing a dependency, +1 when adding a library, else 0.',
    "",
    "## Criteria to score",
    JSON.stringify(
      opts.criteria.map((c) => ({ id: c.id, angle: c.angle, question: c.question, checks: c.checks ?? [] })),
      null,
      2,
    ),
  ];

  if (opts.extraContext?.trim()) {
    const maxExtraChars = Math.min(24_000, Math.max(2_000, Math.floor(maxTokens * 0.25) * 4));
    sections.push("", opts.extraContext.trim().slice(0, maxExtraChars));
  }

  if (relevantStatic.length > 0) {
    sections.push(
      "",
      "## Static Engine Findings (already detected deterministically — use as X-ray pointers)",
      JSON.stringify(relevantStatic.slice(0, 100), null, 2),
    );
  }

  sections.push("", "## Embedded Source Files");
  let usedChars = sections.join("\n").length;
  let included = 0;

  for (const rel of opts.files) {
    let content: string;
    try {
      content = await readFile(join(opts.repoDir, rel), "utf8");
    } catch {
      continue;
    }
    let block = `\n### FILE: ${rel}\n\`\`\`\n${content}\n\`\`\``;
    if (usedChars + 1 + block.length > maxChars) {
      if (included > 0) break;
      const wrapperLen =
        `\n### FILE: ${rel}\n\`\`\`\n\n/* [truncated to fit ${maxTokens}-token chunk budget] */\n\`\`\``
          .length;
      const budgetChars = Math.max(0, maxChars - usedChars - 1 - wrapperLen);
      if (budgetChars <= 0) break;
      block = `\n### FILE: ${rel}\n\`\`\`\n${content.slice(0, budgetChars)}\n/* [truncated to fit ${maxTokens}-token chunk budget] */\n\`\`\``;
    }
    sections.push(block);
    usedChars += 1 + block.length;
    included++;
  }

  const prompt = sections.join("\n");
  return {
    chunkId: opts.chunkId,
    fileCount: included,
    approxTokens: Math.ceil(prompt.length / 4),
    prompt,
  };
}
