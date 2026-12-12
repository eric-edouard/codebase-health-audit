import { formatCoverage } from "../core/coverage";
import {
  formatCostUsd,
  formatFixPacketMarkdown,
  formatRunLabel,
  formatTokens,
  shortDate,
} from "../shared/policy";
import type { BroadMeta, RunDetail, RunListEntry } from "../shared/types";
import type { BroadRead, CutCandidate } from "./broad-schema";
import { GRADES, type Grade } from "./grades";
import { gradeIndex, isPassing, passSummary } from "./ladder";
import type { Lineage } from "./lineage-schema";
import type { StaticDossier } from "./schemas";
import type { MergedCriterion, StoredScoreboard } from "./scoreboard-schema";

interface RenderCtx {
  sha: string;
  repoWebUrl: string | null;
  currentRunId: string;
  runs: readonly RunListEntry[];
  runPrefix: string;
}

const GRADE_ICON: Record<Grade, string> = {
  A: "🟢",
  B: "🟢",
  C: "🟡",
  D: "🟠",
  E: "🔴",
};

function escCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

function slugAnchor(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function fileBlobLink(repoWebUrl: string | null, sha: string, file: string, line?: number): string {
  const label = line ? `\`${file}:${line}\`` : `\`${file}\``;
  if (!repoWebUrl) return label;
  const hash = line ? `#L${line}` : "";
  return `[${label}](${repoWebUrl}/blob/${sha}/${file}${hash})`;
}

function formatLineageMd(lineage: Lineage | undefined, ctx: RenderCtx): string {
  if (!lineage) return "";
  if (lineage.firstSeenRunId === ctx.currentRunId) return " · `New`";
  const { label, found } = formatRunLabel(lineage.firstSeenRunId, ctx.runs);
  const note = lineage.unconfirmedCount ? " · not re-confirmed" : "";
  if (found) return ` · [Since ${label}${note}](${ctx.runPrefix}${lineage.firstSeenRunId}.md)`;
  return ` · \`Since ${label}${note}\``;
}

function formatFixedOriginMd(firstSeenRunId: string | undefined, ctx: RenderCtx): string {
  if (!firstSeenRunId) return "`Fixed`";
  const { label, found } = formatRunLabel(firstSeenRunId, ctx.runs);
  return found
    ? `\`Fixed\` · [from ${label}](${ctx.runPrefix}${firstSeenRunId}.md)`
    : `\`Fixed\` · \`from ${label}\``;
}

function summarizeCell(items: readonly MergedCriterion[], linkAnchors: boolean): string {
  if (items.length === 0) return "—";
  const graded = items.filter((c): c is MergedCriterion & { grade: Grade } => c.grade !== null);
  const ungradedCount = items.length - graded.length;
  let worst: Grade | null = null;
  for (const g of graded) {
    if (!worst || gradeIndex(g.grade) > gradeIndex(worst)) worst = g.grade;
  }
  const base = worst ? `${GRADE_ICON[worst]} **${worst}**` : "⚪ **?**";
  const flags: string[] = [];
  if (ungradedCount > 0 && worst) flags.push(`+${ungradedCount}?`);
  if (items.every((c) => c.trend === "carried")) flags.push("carried");
  if (items.some((c) => c.disputed)) flags.push("⚡");
  if (items.some((c) => c.single)) flags.push("1×");
  if (items.some((c) => c.defects.some((d) => d.confirmed))) flags.push("!");
  const label = flags.length > 0 ? `${base} <sub>${flags.join(" ")}</sub>` : base;
  const first = items[0];
  if (!linkAnchors || !first) return label;
  return `[${label}](#cell-${slugAnchor(`${first.area}-${first.angle}`)})`;
}

function renderMatrixTable(board: StoredScoreboard, linkAnchors: boolean): string {
  const presentAngles = [...new Set(board.criteria.map((c) => c.angle))];
  const areaKeys = [...new Set(board.criteria.map((c) => c.area))];
  const header = `| Area | Pass | ${presentAngles.join(" | ")} |`;
  const sep = `| --- | :---: | ${presentAngles.map(() => ":---:").join(" | ")} |`;
  const rows = areaKeys.map((area) => {
    const areaItems = board.criteria.filter((c) => c.area === area);
    const counted = areaItems.filter((c) => c.counted);
    const passing = counted.filter((c) => isPassing(c.grade)).length;
    const cells = presentAngles.map((angle) =>
      summarizeCell(
        areaItems.filter((c) => c.angle === angle),
        linkAnchors,
      ),
    );
    return `| **${escCell(area)}** | ${passing}/${counted.length} | ${cells.join(" | ")} |`;
  });
  return [header, sep, ...rows].join("\n");
}

function renderCutsList(cuts: readonly CutCandidate[], ctx: RenderCtx): string[] {
  return cuts.map((c, idx) => {
    const paths = c.paths
      .slice(0, 6)
      .map((p) => fileBlobLink(ctx.repoWebUrl, ctx.sha, p))
      .join(", ");
    const more = c.paths.length > 6 ? ` (+${c.paths.length - 6} more)` : "";
    const savings = c.estimatedLines > 0 ? ` · **-${c.estimatedLines} lines**` : "";
    const deps = c.estimatedDeps !== 0 ? ` · ${c.estimatedDeps > 0 ? "+" : ""}${c.estimatedDeps} dep` : "";
    const lin = formatLineageMd(c.lineage, ctx);
    const decision =
      "writtenDecision" in c && typeof c.writtenDecision === "string"
        ? ` — _Decision:_ ${escCell(c.writtenDecision)}`
        : "";
    return `${idx + 1}. \`${c.tag}\` **${escCell(c.what)}** → ${escCell(c.replacement)}${savings}${deps}${lin}${paths ? ` (${paths}${more})` : ""}${decision}`;
  });
}

function renderRisksSubsection(broad: BroadRead, ctx: RenderCtx): string[] {
  if (broad.systemicRisks.length === 0 && broad.resolvedRisks.length === 0) return [];
  const out: string[] = ["### Systemic Risks", ""];
  for (const r of broad.systemicRisks) {
    const sev = r.severity === "high" ? "🔴 high" : r.severity === "medium" ? "🟡 medium" : "⚪ low";
    const areas = r.areas.length > 0 ? ` · \`${r.areas.join("`, `")}\`` : "";
    const lin = formatLineageMd(r.lineage, ctx);
    out.push(`- **${escCell(r.title)}** (${sev}${areas}${lin}) — ${escCell(r.summary)}`);
  }
  if (broad.resolvedRisks.length > 0) {
    out.push("", "#### Resolved Risks", "");
    for (const rr of broad.resolvedRisks) {
      out.push(
        `- ~~${escCell(rr.title)}~~ (${formatFixedOriginMd(rr.firstSeenRunId, ctx)}) — ${escCell(rr.resolutionNote)}`,
      );
    }
  }
  out.push("");
  return out;
}

function renderCutLedgerSubsection(broad: BroadRead, ctx: RenderCtx): string[] {
  if (broad.cleanCuts.length === 0 && broad.needsOwnerDecision.length === 0) return [];
  const out: string[] = [
    "### Cut Ledger",
    "",
    `Clean cuts: **-${broad.netSavings.cleanLines.toLocaleString("en-US")} lines** · With owner decisions: **-${broad.netSavings.withDecisionsLines.toLocaleString("en-US")} lines**`,
    "",
  ];
  if (broad.cleanCuts.length > 0)
    out.push("#### Clean Cuts", "", ...renderCutsList(broad.cleanCuts, ctx), "");
  if (broad.needsOwnerDecision.length > 0) {
    out.push("#### Needs Owner Decision", "", ...renderCutsList(broad.needsOwnerDecision, ctx), "");
  }
  return out;
}

function renderBroadSection(broad: BroadRead | null, broadMeta: BroadMeta | null, ctx: RenderCtx): string[] {
  if (!broad) return [];
  const out: string[] = ["## Global Read", ""];
  if (broadMeta?.carriedFromRunId) {
    out.push(
      `> [!WARNING]`,
      `> Carried from an earlier full audit ([${shortDate(broadMeta.carriedFromRunId)}](${ctx.runPrefix}${broadMeta.carriedFromRunId}.md) · \`${broadMeta.carriedFromSha?.slice(0, 7) ?? ""}\`). This run freshly scored ${broadMeta.freshCount}/${broadMeta.totalCount} cells.`,
      "",
    );
  }
  out.push(broad.headline, "");
  out.push(...renderRisksSubsection(broad, ctx));
  out.push(...renderCutLedgerSubsection(broad, ctx));
  if (broad.topPriorities.length > 0) {
    out.push(
      "### Top Priorities",
      "",
      ...broad.topPriorities.map((p) => `- **${escCell(p.title)}** — ${escCell(p.why)}`),
      "",
    );
  }
  if (broad.e2eGaps.length > 0) {
    out.push(
      "### End-to-End Gaps",
      "",
      ...broad.e2eGaps.map((g) => `- **${escCell(g.flow)}** — ${escCell(g.gap)}`),
      "",
    );
  }
  if (broad.limits) out.push("> [!NOTE]", `> **Limits:** ${broad.limits}`, "");
  return out;
}

function renderClauseTable(c: MergedCriterion, ctx: RenderCtx): string[] {
  const checkIds = Object.keys(c.checks);
  if (checkIds.length === 0) return [];
  const failingById = new Map(c.failingClauses.map((f) => [f.id, f]));
  const out = ["| Clause | Status | Evidence |", "| --- | :---: | --- |"];
  for (const id of checkIds) {
    const val = c.checks[id];
    const failMeta = failingById.get(id);
    const status = val === true ? "✅ pass" : val === false ? "❌ fail" : "⚪ unknown";
    const lin = val === false ? formatLineageMd(c.clauseLineage?.[id], ctx) : "";
    const quotes = (c.quotesByClause[id] ?? [])
      .slice(0, 2)
      .map(
        (q) => `${fileBlobLink(ctx.repoWebUrl, ctx.sha, q.file, q.line)} \`${escCell(q.text.slice(0, 80))}\``,
      )
      .join("<br>");
    const askText = failMeta ? `**[${failMeta.tier}]** ${escCell(failMeta.ask)}${lin}` : `\`${id}\`${lin}`;
    out.push(`| ${askText} | ${status} | ${quotes || "—"} |`);
  }
  out.push("");
  return out;
}

function renderCriterionBody(c: MergedCriterion, ctx: RenderCtx): string[] {
  const flags = [
    c.stale ? "stale, requires reassessment" : c.trend === "carried" ? "carried from previous run" : null,
    c.disputed ? "disputed between scorers" : null,
    c.single ? "single-scorer" : null,
    c.previous && c.grade && c.previous !== c.grade ? `${c.previous} → ${c.grade}` : null,
  ].filter(Boolean);
  const out: string[] = [
    `**${c.id}** — ${c.question}${flags.length > 0 ? ` _(${flags.join(" · ")})_` : ""}`,
    "",
  ];
  if (c.measured) {
    const ladderStr = GRADES.filter((g) => g in (c.measured?.max ?? {}))
      .map((g) => `${g} ≤ ${c.measured?.max[g]}`)
      .join(" · ");
    out.push(`- **Measured:** \`${c.measured.value}\` (${ladderStr}) via \`${c.measured.command}\``, "");
  }
  out.push(...renderClauseTable(c, ctx));
  if (c.resolvedClauses?.length) {
    out.push(
      "**Fixed in this audit:**",
      ...c.resolvedClauses.map(
        (rc) => `- [${rc.tier}] ${escCell(rc.ask)} (${formatFixedOriginMd(rc.firstSeenRunId, ctx)})`,
      ),
      "",
    );
  }
  if (c.defects.length > 0) {
    out.push(
      "**Defects:**",
      ...c.defects.map((d) => {
        const badge = d.confirmed ? "confirmed" : `slot ${d.slot.toUpperCase()}`;
        return `- \`${badge}\` ${escCell(d.harm)} (${fileBlobLink(ctx.repoWebUrl, ctx.sha, d.file)}${formatLineageMd(d.lineage, ctx)})`;
      }),
      "",
    );
  }
  return out;
}

function renderCellsBreakdown(board: StoredScoreboard, ctx: RenderCtx): string[] {
  const out: string[] = ["## Cell Breakdown", ""];
  const byArea = new Map<string, MergedCriterion[]>();
  for (const c of board.criteria) {
    const list = byArea.get(c.area) ?? [];
    list.push(c);
    byArea.set(c.area, list);
  }
  for (const [area, items] of byArea) {
    const nonA = items.filter((c) => c.grade !== "A");
    const passingA = items.filter((c) => c.grade === "A");
    out.push(`### ${area}`, "");
    const seenAnchors = new Set<string>();
    const emitCriteria = (list: readonly MergedCriterion[]) => {
      for (const c of list) {
        const anchor = `cell-${slugAnchor(`${c.area}-${c.angle}`)}`;
        if (!seenAnchors.has(anchor)) {
          seenAnchors.add(anchor);
          out.push(`<a id="${anchor}"></a>`);
        }
        out.push(...renderCriterionBody(c, ctx));
      }
    };
    if (nonA.length > 0) emitCriteria(nonA);
    if (passingA.length > 0) {
      out.push(`<details><summary>Passing A criteria (${passingA.length})</summary>`, "");
      emitCriteria(passingA);
      out.push("</details>", "");
    }
  }
  return out;
}

function renderStaticToolsSection(dossier: StaticDossier | null): string[] {
  if (!dossier) return [];
  const entries = Object.entries(dossier.tools);
  if (entries.length === 0) return [];
  const lines = [
    "## Static Tools",
    "",
    `<details><summary>${entries.length} static checks · ${dossier.findings.length} findings</summary>`,
    "",
    "| Tool | Status | Findings | Summary |",
    "| --- | :---: | :---: | --- |",
    ...entries.map(([name, tool]) => {
      const icon = tool.status === "done" ? "✅" : tool.status === "skipped" ? "⏭️" : "❌";
      return `| \`${escCell(name)}\` | ${icon} | ${tool.findingCount} | ${escCell(tool.reason ?? `${tool.durationMs}ms`)} |`;
    }),
    "",
    "</details>",
    "",
  ];
  return lines;
}

function formatRunHeaderMeta(detail: RunDetail, board: StoredScoreboard): string[] {
  const { passing, counted, pct, freshCount } = passSummary(board.criteria);
  const scope =
    freshCount > 0 && freshCount < board.criteria.length
      ? `Partial (${freshCount}/${board.criteria.length} freshly scored, ${board.criteria.length - freshCount} carried)`
      : "Full";
  const shaLabel = board.commitUrl
    ? `[\`${board.sha.slice(0, 7)}\`](${board.commitUrl})`
    : `\`${board.sha.slice(0, 7)}\``;
  const usageStr = board.usage?.total.incomplete
    ? " · usage incomplete"
    : board.usage
      ? ` · ${formatTokens(board.usage.total.inputTokens + board.usage.total.cachedInputTokens + board.usage.total.cacheWriteTokens + board.usage.total.outputTokens)} tokens (${formatCostUsd(board.usage.total.costUsd, board.usage.total.estimated)})`
      : "";
  const lines = [
    `**Score:** ${passing}/${counted} passing (${pct}%) · **Commit:** ${shaLabel} · **Scope:** ${scope}${usageStr}`,
  ];
  if (board.coverage) lines.push(escCell(formatCoverage(board.coverage)));
  if (board.reused !== undefined)
    lines.push(
      "**Coverage:** " +
        board.criteria.filter((c) => c.grade !== null).length +
        " graded · " +
        board.criteria.filter((c) => c.stale).length +
        " stale · " +
        board.criteria.filter((c) => c.single).length +
        " single-scorer · " +
        board.reused +
        " scorer responses reused",
    );
  if (board.models) {
    lines.push(
      `**Models:** A: \`${board.models.scorerA ?? "none"}\` · B: \`${board.models.scorerB ?? "none"}\` · Broad: \`${board.models.broad ?? "skipped"}\``,
    );
  }
  return [`# Codebase Health Audit — ${detail.repo} (${shortDate(board.at ?? detail.runId)})`, "", ...lines];
}

/** Render a complete self-contained Markdown report for a single audit run (HTML-viewer parity). */
export function renderRunMarkdown(
  detail: RunDetail,
  opts: {
    runs: readonly RunListEntry[];
    prevRunId?: string | null;
    nextRunId?: string | null;
    repoWebUrl: string | null;
    dashboardRelPath?: string;
  },
): string {
  const board = detail.scoreboard;
  if (!board) return `# Audit ${detail.runId}\n\nNo scoreboard recorded.\n`;

  const nav = [
    opts.prevRunId ? `[← Previous](./${opts.prevRunId}.md)` : "← Previous",
    `[Dashboard](${opts.dashboardRelPath ?? "../README.md"})`,
    opts.nextRunId ? `[Next →](./${opts.nextRunId}.md)` : "Next →",
  ].join(" · ");
  const ctx: RenderCtx = {
    sha: board.sha,
    repoWebUrl: opts.repoWebUrl,
    currentRunId: detail.runId,
    runs: opts.runs,
    runPrefix: "./",
  };
  const header = formatRunHeaderMeta(detail, board);
  const out: string[] = [
    header[0] ?? "",
    "",
    nav,
    "",
    ...header.slice(2),
    "",
    "## Matrix",
    "",
    renderMatrixTable(board, true),
    "",
    ...renderBroadSection(detail.broadRead, detail.broadMeta ?? null, ctx),
  ];

  if (board.fixPackets.length > 0) {
    out.push(
      "## Fix Packets",
      "",
      `<details><summary>${board.fixPackets.length} prioritized fix packets</summary>`,
      "",
    );
    for (const pkt of board.fixPackets) out.push(formatFixPacketMarkdown(pkt), "---", "");
    out.push("</details>", "");
  }

  out.push(...renderCellsBreakdown(board, ctx));
  out.push(...renderStaticToolsSection(detail.staticDossier));
  return `${out.join("\n").trimEnd()}\n`;
}

function renderTrendChart(runs: readonly RunListEntry[]): string[] {
  const series = [...runs].slice(0, 20).reverse();
  if (series.length < 2) return [];
  const labels = series.map((r) => `"${r.at.slice(5, 10)}"`).join(", ");
  const values = series
    .map((r) => (r.counted > 0 ? Math.round((r.passing / r.counted) * 100) : 0))
    .join(", ");
  return [
    "## Pass-Rate Trend",
    "",
    "```mermaid",
    "xychart-beta",
    '  title "Passing Criteria (%)"',
    `  x-axis [${labels}]`,
    '  y-axis "Pass %" 0 --> 100',
    `  line [${values}]`,
    "```",
    "",
  ];
}

function renderHistoryRow(r: RunListEntry, prev: RunListEntry | undefined): string {
  const delta = prev ? r.passing - prev.passing : null;
  const deltaStr = delta === null ? "—" : delta > 0 ? `+${delta}` : String(delta);
  const shaCell = r.commitUrl ? `[\`${r.sha.slice(0, 7)}\`](${r.commitUrl})` : `\`${r.sha.slice(0, 7)}\``;
  const areaTotal = Object.keys(r.areas).length;
  const scoredAreas = r.scoredScope?.areas.length ?? 0;
  const scope =
    scoredAreas > 0 && scoredAreas < areaTotal ? `Partial (${scoredAreas}/${areaTotal} areas)` : "Full";
  const cost = r.usage?.total.incomplete
    ? "unknown"
    : r.usage
      ? formatCostUsd(r.usage.total.costUsd, r.usage.total.estimated)
      : "—";
  return `| ${shortDate(r.at)} | ${shaCell} | ${r.coverage?.incomplete ? "Incomplete · " : ""}**${r.passing}/${r.counted}** | ${deltaStr} | ${scope} | ${cost} | [View](runs/${r.runId}.md) |`;
}

/** Render the repository's living `docs/health/README.md` dashboard with badges, trend chart, latest matrix, and full history table. */
export function renderDashboardMarkdown(
  runs: readonly RunListEntry[],
  latest: RunDetail,
  opts: { repoWebUrl: string | null; badges?: boolean },
): string {
  const board = latest.scoreboard;
  const out: string[] = [`# Codebase Health — ${latest.repo}`, ""];

  if (opts.badges !== false) {
    out.push(
      '<p align="center">',
      '  <a href="#latest-matrix"><img src="badges/health.svg" alt="Health"></a>',
      '  <a href="#latest-matrix"><img src="badges/grade.svg" alt="Grade"></a>',
      '  <a href="#systemic-risks"><img src="badges/risks.svg" alt="Risks"></a>',
      `  <a href="runs/${latest.runId}.md"><img src="badges/audited.svg" alt="Audited"></a>`,
      "</p>",
      "",
    );
  }

  out.push(`Latest report: [**${shortDate(board?.at ?? latest.runId)}**](runs/${latest.runId}.md)`, "");
  out.push(...renderTrendChart(runs));

  if (board) {
    out.push("## Latest Matrix", "", renderMatrixTable(board, false), "");
    const ctx: RenderCtx = {
      sha: board.sha,
      repoWebUrl: opts.repoWebUrl,
      currentRunId: latest.runId,
      runs,
      runPrefix: "runs/",
    };
    out.push(...renderBroadSection(latest.broadRead, latest.broadMeta ?? null, ctx));
  }

  out.push(
    "## Audit History",
    "",
    "| Date (UTC) | Commit | Passing | Delta | Scope | Cost | Report |",
    "| --- | --- | :---: | :---: | --- | :---: | --- |",
    ...runs.map((r, i) => renderHistoryRow(r, runs[i + 1])),
    "",
  );
  return `${out.join("\n").trimEnd()}\n`;
}
