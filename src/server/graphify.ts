import { existsSync } from "node:fs";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { createWorktreeSnapshot, removeWorktreeSnapshot, resolveHeadSha } from "../git/snapshot";
import { runCommand } from "../static/exec";

export function isGraphifyInstalled(): boolean {
  return Boolean(Bun.which("graphify"));
}

export function graphifyHtmlPath(runsDir: string, repoSlug: string): string {
  return join(runsDir, repoSlug, "graphify", "graph.html");
}

type GraphifyOutcome = { ok: true; htmlPath: string } | { ok: false; error: string };

const inFlight = new Map<string, Promise<GraphifyOutcome>>();

/** Run `graphify update` on an isolated HEAD worktree snapshot (zero repo pollution, single-flight per repo). */
export function buildGraphifyHtml(repo: string, runsDir: string, repoSlug: string): Promise<GraphifyOutcome> {
  const key = `${repo}::${repoSlug}`;
  const existing = inFlight.get(key);
  if (existing) return existing;

  const task = (async (): Promise<GraphifyOutcome> => {
    if (!isGraphifyInstalled()) {
      return { ok: false, error: "graphify CLI is not installed on PATH." };
    }
    const outDir = join(runsDir, repoSlug, "graphify");
    const snapDir = join(outDir, `.snap-${Date.now()}`);
    const htmlPath = graphifyHtmlPath(runsDir, repoSlug);
    await mkdir(outDir, { recursive: true });
    let created = false;
    try {
      const sha = await resolveHeadSha(repo, "HEAD");
      await createWorktreeSnapshot(repo, sha, snapDir);
      created = true;
      const res = await runCommand(["graphify", "update", snapDir], {
        cwd: snapDir,
        timeoutMs: 120_000,
      });
      if (res.timedOut) return { ok: false, error: "graphify update timed out after 120s." };
      const generated = join(snapDir, "graphify-out", "graph.html");
      if (!existsSync(generated)) {
        const msg = (res.stderr || res.stdout).trim().slice(0, 300);
        return { ok: false, error: msg || `graphify exited with code ${res.exitCode} without graph.html.` };
      }
      await copyFile(generated, htmlPath);
      return { ok: true, htmlPath };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      if (created) await removeWorktreeSnapshot(repo, snapDir).catch(() => undefined);
      await rm(snapDir, { recursive: true, force: true }).catch(() => undefined);
    }
  })().finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, task);
  return task;
}
