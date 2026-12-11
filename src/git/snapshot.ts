import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { extname } from "node:path";
import { runCommand } from "../static/exec";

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
  /(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|uv\.lock)$|\.min\.(?:js|css)$/i;

const activeWorktrees = new Map<string, string>();
let signalHooksInstalled = false;

function cleanupActiveWorktreesSync(): void {
  for (const [dest, repo] of activeWorktrees.entries()) {
    spawnSync("git", ["-C", repo, "worktree", "remove", "--force", dest], {
      cwd: repo,
      stdio: "ignore",
      timeout: 5_000,
    });
    try {
      rmSync(dest, { recursive: true, force: true });
    } catch {
      // best effort during signal shutdown
    }
  }
  activeWorktrees.clear();
}

function ensureSignalCleanup(): void {
  if (signalHooksInstalled) return;
  signalHooksInstalled = true;
  const onSignal = (code: number): void => {
    cleanupActiveWorktreesSync();
    process.exit(code);
  };
  process.once("SIGINT", () => onSignal(130));
  process.once("SIGTERM", () => onSignal(143));
}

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

/** Convert origin remote URL + commit SHA into a 1-click browser commit URL (GitHub/GitLab). */
// fallow-ignore-next-line unused-export
export function buildCommitUrl(remoteUrl: string, sha: string): string | null {
  const trimmed = remoteUrl.trim().replace(/\.git$/, "");
  const ssh = trimmed.match(/^git@([^:]+):(.+)$/);
  if (ssh?.[1] && ssh[2]) {
    return `https://${ssh[1]}/${ssh[2]}/commit/${sha}`;
  }
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return `${trimmed}/commit/${sha}`;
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
  ensureSignalCleanup();
  await git(repo, ["worktree", "add", "-q", "--detach", dest, sha]);
  activeWorktrees.set(dest, repo);
}

export async function removeWorktreeSnapshot(repo: string, dest: string): Promise<void> {
  activeWorktrees.delete(dest);
  await runCommand(["git", "-C", repo, "worktree", "remove", "--force", dest], {
    cwd: repo,
    timeoutMs: 15_000,
  });
  await rm(dest, { recursive: true, force: true });
}
