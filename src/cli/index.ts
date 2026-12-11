#!/usr/bin/env bun
import { join, resolve } from "node:path";
import { Command } from "commander";
import { MapSchema } from "../core/schemas";
import { discoverLocalProviders, flattenDiscoveredModels, type ThinkingEffort } from "../discovery/providers";
import { recommendModels, resolveExactModel, type SelectedModel } from "../discovery/tiers";
import { runAuditPipeline } from "../engine/pipeline";
import { compareScoreboards, defaultRunsDir, listRuns, loadRunDetail } from "../engine/store";
import { startUiServer } from "../server/index";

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
  .command("audit")
  .description("Run a headless architecture health audit against a git repository")
  .argument("<repo>", "Path to git repository")
  .option("--ref <ref>", "Git ref/branch/SHA to audit (default: HEAD)")
  .option("--scorer-a <model>", "Exact model ID for Slot A scorer (must match a discovered local model)")
  .option("--scorer-b <model>", "Exact model ID for Slot B scorer (must match a discovered local model)")
  .option("--broad-model <model>", "Exact model ID for final Broad Read")
  .option("--effort <level>", "Override thinking effort (low|medium|high)")
  .option("--static-only", "Run only the ephemeral static engine (0 LLM tokens)")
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
        effort?: ThinkingEffort;
        staticOnly?: boolean;
        runsDir?: string;
        json?: boolean;
      },
    ) => {
      const repo = resolve(repoArg);
      let scorerA: SelectedModel | undefined;
      let scorerB: SelectedModel | undefined;
      let broadModel: SelectedModel | null = null;

      if (!opts.staticOnly) {
        const models = flattenDiscoveredModels(await discoverLocalProviders());
        const rec = recommendModels(models);
        scorerA = opts.scorerA ? resolveExactModel(opts.scorerA, models, opts.effort) : rec?.scorerA;
        scorerB = opts.scorerB ? resolveExactModel(opts.scorerB, models, opts.effort) : rec?.scorerB;
        broadModel = opts.broadModel
          ? resolveExactModel(opts.broadModel, models, opts.effort)
          : (rec?.broad ?? null);
      }

      const mapFile = Bun.file(join(repo, "docs/health/map.json"));
      const map = (await mapFile.exists()) ? MapSchema.parse(await mapFile.json()) : undefined;

      const outcome = await runAuditPipeline({
        repo,
        ref: opts.ref,
        runsDir: opts.runsDir,
        staticOnly: opts.staticOnly,
        map,
        scorerA,
        scorerB,
        broadModel,
      });

      if (opts.json) {
        console.log(JSON.stringify(outcome, null, 2));
        return;
      }
      console.log(`Run ${outcome.runId} @ ${outcome.sha.slice(0, 9)}`);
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
      console.log(`${r.repo.padEnd(22)} ${r.runId}  ${r.sha.slice(0, 9)}  ${r.passing}/${r.counted} passing`);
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
        `${baseId} (${cmp.baseSha.slice(0, 8)}) → ${headId} (${cmp.headSha.slice(0, 8)}): ${sign}${cmp.passingDelta} passing`,
      );
      for (const i of cmp.improved) console.log(`  ↑ ${i.id}: ${i.from} → ${i.to}`);
      for (const r of cmp.regressed) console.log(`  ↓ ${r.id}: ${r.from} → ${r.to}`);
    },
  );

program
  .command("ui")
  .description("Launch the local live audit & reader UI")
  .argument("[repo]", "Path to git repository", ".")
  .option("--port <port>", "Local port (default: 4173)", "4173")
  .option("--runs-dir <dir>", "Directory storing run artifacts")
  .action((repoArg: string, opts: { port: string; runsDir?: string }) => {
    const server = startUiServer({
      repo: resolve(repoArg),
      runsDir: opts.runsDir,
      port: Number(opts.port) || 4173,
    });
    console.log(`Codebase Health Audit UI running at http://127.0.0.1:${server.port}`);
  });

if (import.meta.main) {
  program.parseAsync(process.argv).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
