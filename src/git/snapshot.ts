import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { lstat, readFile, rm } from "node:fs/promises";
import { extname, join } from "node:path";
import { registerShutdownHook, runCommand, runCommandSync } from "../static/exec";

const BINARY_OR_VENDORED_EXTS = new Set([
  ".onnx",
  ".bin",
  ".m4a",
  ".caf",
  ".aiff",
  ".flac",
  ".aac",
  ".mp4a",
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

function cleanupActiveWorktreesSync(): void {
  for (const [dest, repo] of activeWorktrees.entries()) {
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

// Configuration can change resolution even when excluded from model input.
export async function configurationHash(repo: string, tracked: readonly string[]) {
  const hash = createHash("sha256");
  for (const path of tracked
    .filter((f) =>
      /(^|\/)(package\.json|tsconfig[^/]*\.json|[^/]+\.lockb?|pnpm-lock\.yaml|package-lock\.json|biome\.jsonc?)$/.test(
        f,
      ),
    )
    .sort()) {
    const file = join(repo, path);
    if (!(await lstat(file)).isFile()) continue;
    hash.update(
      JSON.stringify([
        path,
        createHash("sha256")
          .update(await readFile(file))
          .digest("hex"),
      ]),
    );
  }
  return hash.digest("hex");
}
// Extensionless fixtures and symlinks must not leak bytes outside the snapshot into prompts.
export async function snapshotSources(repo: string, tracked: string[]) {
  const files: string[] = [],
    omitted: string[] = [];
  for (const path of filterSourceFiles(tracked)) {
    const file = join(repo, path);
    if (!(await lstat(file)).isFile() || (await readFile(file)).includes(0)) omitted.push(path);
    else files.push(path);
  }
  return { files, omitted };
}

export async function runGit(repo: string, args: readonly string[]): Promise<string> {
  const res = await runCommand(["git", "-C", repo, ...args], { cwd: repo, timeoutMs: 30_000 });
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr.trim() || res.stdout.trim()}`);
  }
  return res.stdout.trim();
}

export function trackActiveWorktree(dest: string, repo: string): void {
  activeWorktrees.set(dest, repo);
}

export function untrackActiveWorktree(dest: string): void {
  activeWorktrees.delete(dest);
}

export async function resolveHeadSha(repo: string, ref = "HEAD"): Promise<string> {
  return runGit(repo, ["rev-parse", "--verify", `${ref}^{commit}`]);
}

export async function listTrackedFiles(repo: string, sha?: string): Promise<string[]> {
  const out = sha
    ? await runGit(repo, ["ls-tree", "-r", "--name-only", sha])
    : await runGit(repo, ["ls-files"]);
  return out.split(/\r?\n/).filter(Boolean);
}

/** Convert origin remote URL into a clean HTTPS repo URL, stripping any embedded credentials. */
function buildRepoWebUrl(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim().replace(/\.git$/, "");
  const ssh = trimmed.match(/^git@([^:]+):(.+)$/);
  if (ssh?.[1] && ssh[2]) {
    return `https://${ssh[1]}/${ssh[2]}`;
  }
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    try {
      const u = new URL(trimmed);
      u.username = "";
      u.password = "";
      return u.toString().replace(/\/$/, "");
    } catch {
      return null;
    }
  }
  return null;
}

export async function resolveRepoWebUrl(repo: string): Promise<string | null> {
  try {
    return buildRepoWebUrl(await runGit(repo, ["remote", "get-url", "origin"]));
  } catch {
    return null;
  }
}

export async function resolveCommitUrl(repo: string, sha: string): Promise<string | null> {
  const base = await resolveRepoWebUrl(repo);
  return base ? `${base}/commit/${sha}` : null;
}

export async function createWorktreeSnapshot(repo: string, dest: string, sha: string): Promise<void> {
  activeWorktrees.set(dest, repo);
  try {
    await runGit(repo, ["worktree", "add", "-q", "--detach", dest, sha]);
  } catch (err) {
    activeWorktrees.delete(dest);
    throw err;
  }
}

export async function removeWorktreeSnapshot(repo: string, dest: string): Promise<void> {
  try {
    await runCommand(["git", "-C", repo, "worktree", "remove", "--force", dest], {
      cwd: repo,
      timeoutMs: 15_000,
    });
    await rm(dest, { recursive: true, force: true });
  } finally {
    activeWorktrees.delete(dest);
  }
}
