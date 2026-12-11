import { existsSync, lstatSync, rmSync, unlinkSync } from "node:fs";
import { lstat, rm, symlink, unlink } from "node:fs/promises";
import { extname, join } from "node:path";
import { registerShutdownHook, runCommand, runCommandSync } from "../static/exec";

const BINARY_OR_VENDORED_EXTS = new Set([
  ".onnx",
  ".bin",
  ".wav",
  ".mp3",
  ".mp4",
  ".mov",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".avif",
  ".heic",
  ".gif",
  ".ico",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".wasm",
  ".ttf",
  ".otf",
  ".woff",
  ".woff2",
  ".lock",
]);

const BINARY_OR_VENDORED_RE =
  /(?:^|\/)(?:node_modules|vendor|third_party|dist|build|\.next)\/|(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|uv\.lock|Cargo\.lock|poetry\.lock|Gemfile\.lock)$|\.min\.(?:js|css)$/i;

const activeWorktrees = new Map<string, string>();

function unlinkNodeModulesSync(dest: string): void {
  const nm = join(dest, "node_modules");
  try {
    if (lstatSync(nm).isSymbolicLink()) unlinkSync(nm);
  } catch {
    // not present or already removed
  }
}

function cleanupActiveWorktreesSync(): void {
  for (const [dest, repo] of activeWorktrees.entries()) {
    unlinkNodeModulesSync(dest);
    runCommandSync(["git", "-C", repo, "worktree", "remove", "--force", dest], {
      cwd: repo,
      timeoutMs: 5_000,
    });
    try {
      rmSync(dest, { recursive: true, force: true });
    } catch {
      // best effort during signal shutdown
    }
  }
  activeWorktrees.clear();
}

registerShutdownHook(cleanupActiveWorktreesSync);

function isExcludedAsset(path: string): boolean {
  return BINARY_OR_VENDORED_EXTS.has(extname(path).toLowerCase()) || BINARY_OR_VENDORED_RE.test(path);
}

export function filterSourceFiles(files: readonly string[]): string[] {
  return files.filter((f) => !isExcludedAsset(f));
}

async function git(repo: string, args: readonly string[]): Promise<string> {
  const res = await runCommand(["git", "-C", repo, ...args], { cwd: repo, timeoutMs: 30_000 });
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr.trim() || res.stdout.trim()}`);
  }
  return res.stdout.trim();
}

export async function resolveHeadSha(repo: string, ref = "HEAD"): Promise<string> {
  return git(repo, ["rev-parse", "--verify", `${ref}^{commit}`]);
}

export async function listTrackedFiles(repo: string, sha?: string): Promise<string[]> {
  const out = sha ? await git(repo, ["ls-tree", "-r", "--name-only", sha]) : await git(repo, ["ls-files"]);
  return out.split(/\r?\n/).filter(Boolean);
}

/** Convert origin remote URL + commit SHA into a 1-click browser commit URL (GitHub/GitLab), stripping any embedded credentials. */
function buildCommitUrl(remoteUrl: string, sha: string): string | null {
  const trimmed = remoteUrl.trim().replace(/\.git$/, "");
  const ssh = trimmed.match(/^git@([^:]+):(.+)$/);
  if (ssh?.[1] && ssh[2]) {
    return `https://${ssh[1]}/${ssh[2]}/commit/${sha}`;
  }
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    try {
      const u = new URL(trimmed);
      u.username = "";
      u.password = "";
      return `${u.toString().replace(/\/$/, "")}/commit/${sha}`;
    } catch {
      return null;
    }
  }
  return null;
}

export async function resolveCommitUrl(repo: string, sha: string): Promise<string | null> {
  try {
    const remote = await git(repo, ["remote", "get-url", "origin"]);
    return buildCommitUrl(remote, sha);
  } catch {
    return null;
  }
}

export async function createWorktreeSnapshot(repo: string, dest: string, sha: string): Promise<void> {
  activeWorktrees.set(dest, repo);
  try {
    await git(repo, ["worktree", "add", "-q", "--detach", dest, sha]);
    const srcNodeModules = join(repo, "node_modules");
    const destNodeModules = join(dest, "node_modules");
    if (existsSync(srcNodeModules) && !existsSync(destNodeModules)) {
      await symlink(srcNodeModules, destNodeModules, "dir").catch(() => {});
    }
  } catch (err) {
    activeWorktrees.delete(dest);
    throw err;
  }
}

export async function removeWorktreeSnapshot(repo: string, dest: string): Promise<void> {
  try {
    const destNodeModules = join(dest, "node_modules");
    const st = await lstat(destNodeModules).catch(() => null);
    if (st?.isSymbolicLink()) await unlink(destNodeModules).catch(() => {});
    await runCommand(["git", "-C", repo, "worktree", "remove", "--force", dest], {
      cwd: repo,
      timeoutMs: 15_000,
    });
    await rm(dest, { recursive: true, force: true });
  } finally {
    activeWorktrees.delete(dest);
  }
}
