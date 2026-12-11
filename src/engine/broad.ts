import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type BroadRead, BroadReadSchema, type CutCandidate } from "../core/broad-schema";
import type { PonytailMarker } from "../core/schemas";
import type { TokenUsage } from "../core/usage";
import type { SelectedModel } from "../discovery/tiers";
import { invokeLlmJson } from "../llm/adapters";
import type { EventLog } from "./events";

async function readDecisionDocs(srcDir: string): Promise<string> {
  const parts: string[] = [];
  for (const rel of ["AGENTS.md", "docs/architecture.md"]) {
    const content = await readFile(join(srcDir, rel), "utf8").catch(() => null);
    if (content?.trim()) parts.push(`### ${rel}\n${content.slice(0, 12_000)}`);
  }
  return parts.join("\n\n");
}

function buildBroadPrompt(opts: {
  dossierJson: string;
  cuts?: readonly CutCandidate[];
  markers?: readonly PonytailMarker[];
  decisionDocs: string;
}): string {
  return [
    "# Broad Architecture & Simplification Read",
    "Analyze the candidate cuts, ponytail debt markers, repo decision docs, and scoreboard below. Return STRICT JSON matching this exact shape (do NOT compute netSavings; code computes totals and ranking):",
    JSON.stringify(
      {
        headline: "1-sentence executive summary of the codebase's architecture health",
        systemicRisks: [
          { title: "short title", severity: "high|medium|low", areas: ["area"], summary: "why it matters" },
        ],
        topPriorities: [{ title: "highest-leverage fix", why: "impact", batchId: "batch-01 or null" }],
        e2eGaps: [
          { flow: "cross-area flow name", gap: "what breaks or is untested", areas: ["areaA", "areaB"] },
        ],
        cleanCuts: [
          {
            tag: "delete|yagni|shrink|native|stdlib|library",
            what: "what to cut",
            replacement: "nothing, stdlib/native API, shorter form, or maintained library",
            paths: ["src/file.ts"],
            estimatedLines: 80,
            estimatedDeps: 0,
          },
        ],
        needsOwnerDecision: [
          {
            tag: "delete|yagni|shrink|native|stdlib|library",
            what: "cut that reverses a documented decision",
            replacement: "replacement",
            paths: ["src/file.ts"],
            estimatedLines: 120,
            estimatedDeps: 0,
            writtenDecision: "quote or citation from AGENTS.md / docs/architecture.md / file comment",
          },
        ],
        lookedAtAndKept: [{ subject: "dependency or module checked", why: "why it stays" }],
        limits: "honest 1-sentence scope note on what was estimated or not tested",
      },
      null,
      2,
    ),
    "Only place a cut in needsOwnerDecision when it reverses an explicit decision cited in the repo docs or code comments; otherwise put safe cuts in cleanCuts.",
    "",
    `## Area Scorer Cut Candidates (${opts.cuts?.length ?? 0})`,
    JSON.stringify((opts.cuts ?? []).slice(0, 80), null, 2),
    "",
    `## Deterministic ponytail: Debt Markers (${opts.markers?.length ?? 0})`,
    JSON.stringify((opts.markers ?? []).slice(0, 80), null, 2),
    ...(opts.decisionDocs
      ? ["", "## Repo Decision Docs (for needsOwnerDecision citations)", opts.decisionDocs]
      : []),
    "",
    "## Pre-packed Audit Scoreboard",
    opts.dossierJson.slice(0, 120_000),
  ].join("\n");
}

/** Run the top-tier Broad Read over cuts, debt markers, decision docs, and scoreboard (structured JSON). */
export async function runBroadRead(opts: {
  model: SelectedModel;
  srcDir: string;
  runDir: string;
  dossierJson: string;
  cuts?: readonly CutCandidate[];
  markers?: readonly PonytailMarker[];
  events: EventLog;
  onUsage?: (modelId: string, usage: TokenUsage) => void;
}): Promise<BroadRead | null> {
  opts.events.emit({ type: "broad.started", at: new Date().toISOString(), model: opts.model.model.id });
  const decisionDocs = await readDecisionDocs(opts.srcDir);
  const prompt = buildBroadPrompt({
    dossierJson: opts.dossierJson,
    cuts: opts.cuts,
    markers: opts.markers,
    decisionDocs,
  });

  const res = await invokeLlmJson({
    selected: opts.model,
    prompt,
    cwd: opts.srcDir,
    schema: BroadReadSchema,
    timeoutMs: 180_000,
  });
  opts.onUsage?.(opts.model.model.id, res.usage);

  opts.events.emit({
    type: "broad.done",
    at: new Date().toISOString(),
    durationMs: res.durationMs,
    ok: res.ok,
    usage: res.usage,
    ...(res.ok ? {} : { error: res.error }),
  });

  if (!res.ok) return null;
  await writeFile(join(opts.runDir, "broad.json"), JSON.stringify(res.data, null, 2), "utf8");
  return res.data;
}
