import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PublishConfig } from "../core/publish-schema";
import { runCommand } from "../static/exec";
import { removeWorktreeSnapshot, runGit, trackActiveWorktree, untrackActiveWorktree } from "./snapshot";

export interface GitPublishResult {
  branch: string;
  committed: boolean;
  pushed: boolean;
  commitSha: string | null;
  filesWritten: number;
}

async function refExists(repo: string, ref: string): Promise<boolean> {
  const res = await runCommand(["git", "-C", repo, "rev-parse", "--verify", "--quiet", ref], {
    cwd: repo,
    timeoutMs: 10_000,
  });
  return res.exitCode === 0;
}

async function prepareBranchWorktree(repo: string, dest: string, branch: string): Promise<void> {
  await runCommand(["git", "-C", repo, "fetch", "-q", "origin", branch], {
    cwd: repo,
    timeoutMs: 20_000,
  });

  const localRef = `refs/heads/${branch}`;
  const remoteRef = `refs/remotes/origin/${branch}`;
  const hasLocal = await refExists(repo, localRef);
  const hasRemote = await refExists(repo, remoteRef);

  if (hasLocal) {
    await runGit(repo, ["worktree", "add", "-q", dest, branch]);
    if (hasRemote) {
      await runCommand(["git", "-C", dest, "merge", "--ff-only", `origin/${branch}`], {
        cwd: dest,
        timeoutMs: 15_000,
      });
    }
    return;
  }
  if (hasRemote) {
    await runGit(repo, ["worktree", "add", "-q", "-b", branch, dest, `origin/${branch}`]);
    return;
  }
  await runGit(repo, ["worktree", "add", "-q", "--orphan", "-b", branch, dest]);
}

/**
 * Publish rendered Markdown & SVG files to a dedicated branch inside an isolated temporary worktree.
 * Never touches the user's working tree or active branch, and cleans up on exit or SIGINT.
 */
export async function publishFilesToBranch(opts: {
  repo: string;
  config: PublishConfig;
  files: Record<string, string>;
  commitMessage: string;
}): Promise<GitPublishResult> {
  const { repo, config, files, commitMessage } = opts;
  const workDir = await mkdtemp(join(tmpdir(), "codebase-health-publish-"));
  trackActiveWorktree(workDir, repo);

  try {
    await prepareBranchWorktree(repo, workDir, config.branch);

    const entries = Object.entries(files);
    for (const [relPath, content] of entries) {
      const target = join(workDir, relPath);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    }

    const baseDir = config.dir.replace(/^\/+|\/+$/g, "");
    await runGit(workDir, ["add", "--", baseDir]);
    const status = await runGit(workDir, ["status", "--porcelain", "--", baseDir]);
    if (!status.trim()) {
      return {
        branch: config.branch,
        committed: false,
        pushed: false,
        commitSha: null,
        filesWritten: entries.length,
      };
    }

    await runGit(workDir, ["commit", "--no-verify", "-m", commitMessage]);
    const commitSha = await runGit(workDir, ["rev-parse", "HEAD"]);

    let pushed = false;
    if (config.push) {
      await runGit(workDir, ["push", "--no-verify", "-u", "origin", config.branch]);
      pushed = true;
    }

    return {
      branch: config.branch,
      committed: true,
      pushed,
      commitSha,
      filesWritten: entries.length,
    };
  } finally {
    try {
      await removeWorktreeSnapshot(repo, workDir);
    } catch {
      untrackActiveWorktree(workDir);
    }
  }
}
