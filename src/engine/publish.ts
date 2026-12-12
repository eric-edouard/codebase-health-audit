import { renderHealthBadges } from "../core/badges";
import { renderDashboardMarkdown, renderRunMarkdown } from "../core/markdown";
import type { PublishConfig } from "../core/publish-schema";
import { type GitPublishResult, publishFilesToBranch } from "../git/publish";
import { resolveRepoWebUrl } from "../git/snapshot";
import type { RunDetail, RunListEntry } from "../shared/types";
import { listRuns, loadRunDetail } from "./store";

interface ExportPublishResult {
  runsExported: number;
  latestRunId: string;
  git: GitPublishResult;
}

async function renderRunFiles(opts: {
  runs: readonly RunListEntry[];
  targetIds: readonly string[];
  latestDetail: RunDetail;
  runsDir: string;
  repoSlug: string;
  repoWebUrl: string | null;
  baseDir: string;
}): Promise<{ files: Record<string, string>; runsExported: number }> {
  const files: Record<string, string> = {};
  let runsExported = 0;
  for (const id of opts.targetIds) {
    const idx = opts.runs.findIndex((r) => r.runId === id);
    const detail =
      id === opts.latestDetail.runId
        ? opts.latestDetail
        : await loadRunDetail(opts.runsDir, opts.repoSlug, id);
    if (!detail?.scoreboard) continue;
    files[`${opts.baseDir}/runs/${id}.md`] = renderRunMarkdown(detail, {
      runs: opts.runs,
      prevRunId: idx >= 0 ? (opts.runs[idx + 1]?.runId ?? null) : null,
      nextRunId: idx > 0 ? (opts.runs[idx - 1]?.runId ?? null) : null,
      repoWebUrl: opts.repoWebUrl,
      dashboardRelPath: "../README.md",
    });
    runsExported++;
  }
  return { files, runsExported };
}

/**
 * Render Markdown reports + SVG status badges for a repository's audit history and publish them
 * to the configured git branch inside an isolated worktree.
 */
export async function exportAndPublishRepo(opts: {
  repo: string;
  runsDir: string;
  repoSlug: string;
  config: PublishConfig;
  all?: boolean;
  runId?: string;
}): Promise<ExportPublishResult | null> {
  const runs = await listRuns(opts.runsDir, opts.repoSlug);
  const latestEntry = runs[0];
  if (!latestEntry) return null;
  const latestDetail = await loadRunDetail(opts.runsDir, opts.repoSlug, latestEntry.runId);
  if (!latestDetail?.scoreboard) return null;

  const repoWebUrl = await resolveRepoWebUrl(opts.repo);
  const baseDir = opts.config.dir.replace(/^\/+|\/+$/g, "");
  const targetIds = opts.all ? runs.map((r) => r.runId) : [opts.runId ?? latestEntry.runId];

  const { files, runsExported } = await renderRunFiles({
    runs,
    targetIds,
    latestDetail,
    runsDir: opts.runsDir,
    repoSlug: opts.repoSlug,
    repoWebUrl,
    baseDir,
  });

  files[`${baseDir}/README.md`] = renderDashboardMarkdown(runs, latestDetail, {
    repoWebUrl,
    badges: opts.config.badges,
  });

  if (opts.config.badges) {
    const svgs = renderHealthBadges({
      runId: latestDetail.runId,
      scoreboard: latestDetail.scoreboard,
      broadRead: latestDetail.broadRead,
    });
    for (const [name, svg] of Object.entries(svgs)) {
      files[`${baseDir}/badges/${name}.svg`] = svg;
    }
  }

  const commitMessage = opts.all
    ? `chore(health): backfill ${runsExported} audit reports (${latestEntry.passing}/${latestEntry.counted} passing)`
    : `chore(health): audit ${latestDetail.scoreboard.sha.slice(0, 7)} (${latestEntry.passing}/${latestEntry.counted} passing)`;

  const git = await publishFilesToBranch({
    repo: opts.repo,
    config: opts.config,
    files,
    commitMessage,
  });

  return { runsExported, latestRunId: latestEntry.runId, git };
}
