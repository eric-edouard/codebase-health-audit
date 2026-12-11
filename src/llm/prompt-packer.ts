import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Criterion, StaticFinding } from "../core/schemas";

interface PackedPrompt {
  chunkId: string;
  fileCount: number;
  approxTokens: number;
  prompt: string;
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
  maxTokens?: number;
}): Promise<PackedPrompt> {
  const maxTokens = opts.maxTokens ?? 350_000;
  const fileSet = new Set(opts.files);
  const relevantStatic = opts.staticFindings.filter((f) => fileSet.has(f.file));

  const areaKey = opts.criteria[0]?.area ?? opts.chunkId.split("#")[0] ?? opts.chunkId;
  const sections: string[] = [
    `# Codebase Health Audit — Area Chunk: ${opts.chunkId}`,
    "All source files for this chunk are embedded below. Do NOT run shell commands or search tools; judge directly from the embedded code and quote verbatim.",
    "",
    "## Required JSON Output Format (return ONLY valid JSON, no markdown prose)",
    JSON.stringify(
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
        defects: [],
        wheels: [],
      },
      null,
      2,
    ),
    "",
    "## Criteria to score",
    JSON.stringify(
      opts.criteria.map((c) => ({ id: c.id, angle: c.angle, question: c.question, checks: c.checks ?? [] })),
      null,
      2,
    ),
  ];

  if (relevantStatic.length > 0) {
    sections.push(
      "",
      "## Static Engine Findings (already detected deterministically — use as X-ray pointers)",
      JSON.stringify(relevantStatic.slice(0, 100), null, 2),
    );
  }

  sections.push("", "## Embedded Source Files");
  let usedTokens = Math.ceil(sections.join("\n").length / 4);
  let included = 0;

  for (const rel of opts.files) {
    let content: string;
    try {
      content = await readFile(join(opts.repoDir, rel), "utf8");
    } catch {
      continue;
    }
    const block = `\n### FILE: ${rel}\n\`\`\`\n${content}\n\`\`\``;
    const blockTokens = Math.ceil(block.length / 4);
    if (usedTokens + blockTokens > maxTokens && included > 0) break;
    sections.push(block);
    usedTokens += blockTokens;
    included++;
  }

  return {
    chunkId: opts.chunkId,
    fileCount: included,
    approxTokens: usedTokens,
    prompt: sections.join("\n"),
  };
}
