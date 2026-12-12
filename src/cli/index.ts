#!/usr/bin/env bun

import { existsSync, mkdirSync, readdirSync, watch } from "node:fs";
import { join, resolve } from "node:path";
import { Command } from "commander";
import { renderReadmeBadgesBlock } from "../core/badges";
import { formatCoverage } from "../core/coverage";
import type { AuditEvent } from "../core/events-schema";
import { PublishConfigSchema } from "../core/publish-schema";
import { discoverLocalProviders, flattenDiscoveredModels } from "../discovery/providers";
import { recommendModels, resolveRunModels } from "../discovery/tiers";
import { EventLog } from "../engine/events";
import { planEvidence, runAuditPipeline } from "../engine/pipeline";
import { exportAndPublishRepo } from "../engine/publish";
import { summarizeRunEvents } from "../engine/status";
import {
  compareScoreboards,
  defaultRunsDir,
  listRuns,
  loadPublishConfig,
  loadRepoMap,
  loadRunDetail,
  resolveLatestRunId,
  resolveRepoSlug,
} from "../engine/store";
import { resolveRepoWebUrl } from "../git/snapshot";
import { startUiServer } from "../server/index";
import { formatCostUsd, formatTokens } from "../shared/policy";
import type { EffortLevel as ThinkingEffort } from "../shared/types";
import { runCommand } from "../static/exec";

function openInDefaultBrowser(url: string): void {
  const cmd =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["cmd", "/c", "start", "", url]
        : ["xdg-open", url];
  Bun.spawn(cmd, { stdout: "ignore", stderr: "ignore", stdin: "ignore" });
}

const program = new Command();

program
  .name("codebase-health")
  .description(
    "Framework-agnostic architecture health auditor (static-first + dual-provider LLM verification)",
  )
  .version("2.0.0");

program
  .command("discover")
  .description("Probe locally installed subscription CLIs, models, context windows, and recommended tiers")
  .option("--json", "Output raw JSON")
  .action(async (opts: { json?: boolean }) => {
    const providers = await discoverLocalProviders();
    const models = flattenDiscoveredModels(providers);
    const recommended = recommendModels(models);
    if (opts.json) {
      console.log(JSON.stringify({ providers, recommended }, null, 2));
      return;
    }
    for (const p of providers) {
      const status = p.installed ? `ready (${p.version ?? "installed"})` : "not installed";
      console.log(`${p.provider.padEnd(10)} [${p.cli}] ${status}`);
      for (const m of p.models) {
        console.log(
          `  - ${m.id} (${m.tier}, ${Math.round(m.contextWindow / 1000)}k, effort: ${m.defaultEffort}, ${m.source})`,
        );
      }
    }
    if (recommended) {
      console.log(
        `\nRecommended: Slot A=${recommended.scorerA.model.id} (${recommended.scorerA.effort}), ` +
          `Slot B=${recommended.scorerB.model.id} (${recommended.scorerB.effort}), ` +
          `Broad=${recommended.broad?.model.id ?? "none"}`,
      );
    }
  });

program
  .command("plan <repo>")
  .description("Prepare local evidence and estimate prompt cost without model calls or publishing")
  .requiredOption("--out <dir>", "Private output directory outside audit history")
  .option("--include-deferred", "Plan the entire rubric including parked criteria")
  .option("--tokens <count>", "Input budget per packet", "150000")
  .option("--trusted-probes", "Execute reviewed repository probes")
  .action(
    async (
      repoArg: string,
      opts: { out: string; includeDeferred?: boolean; tokens: string; trustedProbes?: boolean },
    ) => {
      const repo = resolve(repoArg);
      const map = await loadRepoMap(repo, opts.includeDeferred);
      if (!map) throw new Error("Planning requires docs/health/map.json");
      const result = await planEvidence({
        repo,
        map,
        runsDir: resolve(opts.out),
        maxTokensPerChunk: Number(opts.tokens),
        trustedProbes: opts.trustedProbes,
      });
      console.log(JSON.stringify(result, null, 2));
    },
  );

program
  .command("audit")
  .description("Run a headless architecture health audit against a git repository")
  .argument("<repo>", "Path to git repository")
  .option("--ref <ref>", "Git ref/branch/SHA to audit (default: HEAD)")
  .option("--scorer-a <model>", "Exact model ID for Slot A scorer (must match a discovered local model)")
  .option("--scorer-b <model>", "Exact model ID for Slot B scorer (must match a discovered local model)")
  .option("--broad-model <model>", "Exact model ID for final Broad Read")
  .option("--no-broad", "Skip the final Broad Read (useful for fast targeted re-audits)")
  .option("--effort <level>", "Override thinking effort (low|medium|high)")
  .option("--areas <list>", "Comma-separated area keys to audit (row filter)")
  .option("--angles <list>", "Comma-separated angle names to audit (column filter)")
  .option("--trusted-probes", "Execute reviewed repository probe commands as evidence hints")
  .option("--static-only", "Run only the ephemeral static engine (0 LLM tokens)")
  .option(
    "--skeptic-only",
    "Force a fresh skeptical scorer on partial runs. Reuse the other only on exact input matches.",
  )
  .option(
    "--no-publish",
    "Skip automatic Markdown/badge git publishing even if docs/health/publish.json enables it",
  )
  .option("--runs-dir <dir>", "Directory to store run artifacts")
  .option("--json", "Output summary as JSON")
  .action(
    async (
      repoArg: string,
      opts: {
        ref?: string;
        scorerA?: string;
        scorerB?: string;
        broadModel?: string;
        broad?: boolean;
        effort?: ThinkingEffort;
        areas?: string;
        angles?: string;
        staticOnly?: boolean;
        trustedProbes?: boolean;
        skepticOnly?: boolean;
        publish?: boolean;
        runsDir?: string;
        json?: boolean;
      },
    ) => {
      const repo = resolve(repoArg);
      const models = await resolveRunModels({
        ...opts,
        broadModel: opts.broad === false ? null : opts.broadModel,
      });

      const map = await loadRepoMap(repo);

      const areas = opts.areas
        ?.split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const angles = opts.angles
        ?.split(",")
        .map((s) => s.trim())
        .filter(Boolean);

      const outcome = await runAuditPipeline({
        repo,
        ref: opts.ref,
        runsDir: opts.runsDir,
        staticOnly: opts.staticOnly,
        trustedProbes: opts.trustedProbes,
        skepticOnly: opts.skepticOnly,
        noPublish: opts.publish === false,
        map,
        areas,
        angles,
        ...models,
      });

      if (opts.json) {
        console.log(JSON.stringify(outcome, null, 2));
        return;
      }
      console.log(`Run ${outcome.runId} @ ${outcome.sha.slice(0, 9)}`);
      console.log(formatCoverage(outcome.coverage));
      if (outcome.commitUrl) console.log(`Commit: ${outcome.commitUrl}`);
      console.log(
        `Score: ${outcome.passing}/${outcome.counted} passing · ${outcome.fixPacketCount} fix packet(s)`,
      );
      console.log(`Static findings: ${outcome.staticDossier.findings.length}`);
      console.log(`Artifacts: ${outcome.runDir}`);
    },
  );

program
  .command("runs")
  .description("List past audit runs")
  .option("--repo <slug>", "Filter by repository slug")
  .option("--runs-dir <dir>", "Directory storing run artifacts")
  .option("--json", "Output raw JSON")
  .action(async (opts: { repo?: string; runsDir?: string; json?: boolean }) => {
    const runs = await listRuns(opts.runsDir ?? defaultRunsDir(), opts.repo);
    if (opts.json) {
      console.log(JSON.stringify(runs, null, 2));
      return;
    }
    if (runs.length === 0) {
      console.log("No audit runs recorded yet.");
      return;
    }
    for (const r of runs) {
      console.log(
        `${r.repo.padEnd(22)} ${r.runId}  ${r.sha.slice(0, 9)}  ${r.passing}/${r.counted} passing ${r.coverage ? formatCoverage(r.coverage) : "coverage unknown"}`,
      );
    }
  });

program
  .command("compare")
  .description("Compare two runs for the same repository")
  .argument("<repoSlug>", "Repository slug")
  .argument("<baseRunId>", "Earlier run ID")
  .argument("<headRunId>", "Later run ID")
  .option("--runs-dir <dir>", "Directory storing run artifacts")
  .option("--json", "Output raw JSON")
  .action(
    async (repoSlug: string, baseId: string, headId: string, opts: { runsDir?: string; json?: boolean }) => {
      const dir = opts.runsDir ?? defaultRunsDir();
      const [base, head] = await Promise.all([
        loadRunDetail(dir, repoSlug, baseId),
        loadRunDetail(dir, repoSlug, headId),
      ]);
      if (!base?.scoreboard || !head?.scoreboard) {
        throw new Error("One or both runs could not be found.");
      }
      const cmp = compareScoreboards(baseId, base.scoreboard, headId, head.scoreboard);
      if (opts.json) {
        console.log(JSON.stringify(cmp, null, 2));
        return;
      }
      const sign = cmp.passingDelta >= 0 ? "+" : "";
      console.log(
        `${baseId} (${cmp.baseSha.slice(0, 8)}) → ${headId} (${cmp.headSha.slice(0, 8)}): ${sign}${cmp.passingDelta} passing across ${cmp.comparable} comparable grades`,
      );
      for (const i of cmp.improved) console.log(`  ↑ ${i.id}: ${i.from} → ${i.to}`);
      for (const r of cmp.regressed) console.log(`  ↓ ${r.id}: ${r.from} → ${r.to}`);
    },
  );

program
  .command("ui")
  .description("Launch the local live audit & reader UI and open it in your default browser")
  .argument("[repo]", "Path to git repository", ".")
  .option("--port <port>", "Local port (default: 4173)", "4173")
  .option("--runs-dir <dir>", "Directory storing run artifacts")
  .option("--no-open", "Do not automatically open the default browser")
  .action(async (repoArg: string, opts: { port: string; runsDir?: string; open: boolean }) => {
    const pkgRoot = resolve(import.meta.dir, "../..");
    const uiDist = join(pkgRoot, "ui/dist");
    const build = await runCommand(["bun", "run", "ui:build"], { cwd: pkgRoot, timeoutMs: 60000 });
    if (build.exitCode !== 0) throw Error(build.stderr || "UI build failed");
    const server = startUiServer({
      repo: resolve(repoArg),
      runsDir: opts.runsDir,
      port: Number(opts.port) || 4173,
      uiDistDir: uiDist,
    });
    const url = `http://127.0.0.1:${server.port}`;
    console.log(`Codebase Health Audit UI running at ${url}`);
    if (opts.open) openInDefaultBrowser(url);
  });

type TerminalEvent = Extract<AuditEvent, { type: "run.done" | "run.failed" }>;

async function readTerminalEvent(eventsPath: string): Promise<TerminalEvent | null> {
  if (!existsSync(eventsPath)) return null;
  const events = await new EventLog(eventsPath).readAll();
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev && (ev.type === "run.done" || ev.type === "run.failed")) return ev;
  }
  return null;
}

function usageLabel(summary: ReturnType<typeof summarizeRunEvents>) {
  return summary.usage?.incomplete
    ? "Usage incomplete"
    : summary.usage
      ? `${formatTokens(summary.usage.inputTokens + summary.usage.cachedInputTokens + summary.usage.cacheWriteTokens)} in · ${formatTokens(summary.usage.outputTokens)} out · ${formatCostUsd(summary.usage.costUsd, summary.usage.estimated)}`
      : null;
}
function formatWaitSummary(repoSlug: string, slugDir: string, runId: string, ev: TerminalEvent): string {
  const runDir = join(slugDir, runId);
  const done = ev.type === "run.done";
  return JSON.stringify(
    {
      status: done ? "done" : "failed",
      coverage: done ? ev.coverage : undefined,
      repoSlug,
      runId,
      runDir,
      scoreboardPath: join(runDir, "scoreboard.json"),
      broadPath: existsSync(join(runDir, "broad.json")) ? join(runDir, "broad.json") : null,
      batchesDir: join(runDir, "batches"),
      passing: done ? ev.passing : null,
      counted: done ? ev.counted : null,
      fixPacketCount: done ? (ev.fixPacketCount ?? null) : null,
      error: done ? null : ev.error,
    },
    null,
    2,
  );
}

async function findFinishedRun(
  slugDir: string,
  alreadyFinished: ReadonlySet<string>,
  targetRunId?: string,
): Promise<{ runId: string; ev: TerminalEvent } | null> {
  const entries = targetRunId ? [targetRunId] : readdirSync(slugDir).sort().reverse();
  for (const runId of entries) {
    if (alreadyFinished.has(runId)) continue;
    const ev = await readTerminalEvent(join(slugDir, runId, "events.jsonl"));
    if (ev) return { runId, ev };
  }
  return null;
}

async function waitForNextRun(repoDir: string, runsDir: string, targetRunId?: string): Promise<void> {
  const map = await loadRepoMap(repoDir);
  const repoSlug = resolveRepoSlug(repoDir, map);
  const slugDir = join(runsDir, repoSlug);
  mkdirSync(slugDir, { recursive: true });

  const alreadyFinished = new Set<string>();
  if (!targetRunId) {
    for (const entry of readdirSync(slugDir)) {
      if (await readTerminalEvent(join(slugDir, entry, "events.jsonl"))) alreadyFinished.add(entry);
    }
  }

  await new Promise<void>((resolveWait) => {
    let settled = false;
    let scanning = false;
    const scan = async () => {
      if (settled || scanning) return;
      scanning = true;
      try {
        const hit = await findFinishedRun(slugDir, alreadyFinished, targetRunId);
        if (!hit || settled) return;
        settled = true;
        watcher.close();
        clearInterval(timer);
        console.log(formatWaitSummary(repoSlug, slugDir, hit.runId, hit.ev));
        if (hit.ev.type === "run.failed") process.exitCode = 1;
        resolveWait();
      } finally {
        scanning = false;
      }
    };

    const watcher = watch(slugDir, { recursive: true }, () => void scan());
    const timer = setInterval(() => void scan(), 1_000);
    void scan();
  });
}

program
  .command("status")
  .description("Show live or final progress of the latest (or specified) audit run from its events.jsonl")
  .argument("[repo]", "Path to git repository", ".")
  .option("--run <runId>", "Inspect a specific run ID (default: latest)")
  .option("--runs-dir <dir>", "Directory storing run artifacts")
  .option("--json", "Output raw JSON")
  .action(async (repoArg: string, opts: { run?: string; runsDir?: string; json?: boolean }) => {
    const repoDir = resolve(repoArg);
    const runsDir = opts.runsDir ?? defaultRunsDir();
    const repoSlug = resolveRepoSlug(repoDir, await loadRepoMap(repoDir));
    const runId = opts.run ?? (await resolveLatestRunId(runsDir, repoSlug));
    if (!runId) {
      throw new Error(`No audit runs found for ${repoSlug} in ${runsDir}`);
    }
    const eventsPath = join(runsDir, repoSlug, runId, "events.jsonl");
    if (!existsSync(eventsPath)) {
      throw new Error(`Run events not found: ${eventsPath}`);
    }
    const summary = summarizeRunEvents(await new EventLog(eventsPath).readAll(), repoSlug, runId);
    if (opts.json) {
      console.log(JSON.stringify(summary, null, 2));
      return;
    }
    const calls = summary.scorerCalls;
    const parts = [
      `${summary.repo} · ${summary.runId} · ${summary.state} (${summary.phase})`,
      summary.coverage ? formatCoverage(summary.coverage) : null,
      summary.areasTotal > 0 ? `${summary.areasDone}/${summary.areasTotal} areas` : null,
      calls.expected > 0
        ? `${calls.ok}/${calls.expected} scorer calls${calls.failed > 0 ? ` (${calls.failed} failed)` : ""}`
        : null,
      summary.reused ? `${summary.reused} scorer responses reused` : null,
      usageLabel(summary),
      summary.passing !== null && summary.counted !== null
        ? `${summary.passing}/${summary.counted} passing`
        : null,
    ].filter(Boolean);
    console.log(parts.join(" · "));
    for (const p of Object.values(summary.providers))
      console.log(
        `${p.provider}: ${p.active} active, ${p.queued} queued, limit ${p.limit ?? "auto"} (${p.reason ?? "unrestricted"}), requested ${p.requested ?? "auto"}`,
      );
    if (summary.error) console.log(`Error: ${summary.error}`);
  });

program
  .command("export")
  .description("Render Markdown reports and SVG badges for local runs and publish to a dedicated git branch")
  .argument("[repo]", "Path to git repository", ".")
  .option("--all", "Export and backfill all local runs (up to 50) instead of only the latest run")
  .option("--run <runId>", "Export a specific run ID")
  .option(
    "--branch <name>",
    "Target branch override (default from docs/health/publish.json or health-reports)",
  )
  .option("--dir <path>", "Target directory override (default: docs/health)")
  .option("--push", "Push the branch to origin after committing")
  .option("--print-badges-snippet", "Print the README.md badge snippet for this repository and exit")
  .option("--runs-dir <dir>", "Directory storing run artifacts")
  .action(
    async (
      repoArg: string,
      opts: {
        all?: boolean;
        run?: string;
        branch?: string;
        dir?: string;
        push?: boolean;
        printBadgesSnippet?: boolean;
        runsDir?: string;
      },
    ) => {
      const repoDir = resolve(repoArg);
      const existing = await loadPublishConfig(repoDir);
      const config = PublishConfigSchema.parse({
        ...existing,
        mode: "branch",
        ...(opts.branch ? { branch: opts.branch } : {}),
        ...(opts.dir ? { dir: opts.dir } : {}),
        ...(opts.push ? { push: true } : {}),
      });
      if (opts.printBadgesSnippet) {
        const repoWebUrl = await resolveRepoWebUrl(repoDir);
        console.log(renderReadmeBadgesBlock({ dir: config.dir, repoWebUrl, branch: config.branch }));
        return;
      }
      const runsDir = opts.runsDir ?? defaultRunsDir();
      const repoSlug = resolveRepoSlug(repoDir, await loadRepoMap(repoDir));
      const res = await exportAndPublishRepo({
        repo: repoDir,
        runsDir,
        repoSlug,
        config,
        all: opts.all,
        runId: opts.run,
      });
      if (!res) {
        throw new Error(`No audit runs found for ${repoSlug} in ${runsDir}`);
      }
      console.log(
        `Exported ${res.runsExported} run(s) to branch ${res.git.branch} (${res.git.committed ? `commit ${res.git.commitSha?.slice(0, 7)}` : "no changes"}${res.git.pushed ? ", pushed" : ""})`,
      );
    },
  );

program
  .command("wait")
  .description(
    "Wait for the next (or in-flight) audit run on a repository to finish, then print JSON and exit",
  )
  .argument("[repo]", "Path to git repository", ".")
  .option("--run <runId>", "Wait for a specific run ID")
  .option("--runs-dir <dir>", "Directory storing run artifacts")
  .action(async (repoArg: string, opts: { run?: string; runsDir?: string }) => {
    await waitForNextRun(resolve(repoArg), opts.runsDir ?? defaultRunsDir(), opts.run);
  });

if (import.meta.main) {
  program.parseAsync(process.argv).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
