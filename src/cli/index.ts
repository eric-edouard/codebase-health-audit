#!/usr/bin/env bun
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Command } from "commander";
import { MapSchema } from "../core/schemas";
import { discoverLocalProviders, flattenDiscoveredModels, type ThinkingEffort } from "../discovery/providers";
import { recommendModels, resolveExactModel } from "../discovery/tiers";
import { runAuditPipeline } from "../engine/pipeline";

const program = new Command();

program
  .name("codebase-health")
  .description(
    "Framework-agnostic architecture health auditor (static-first + dual-provider LLM verification)",
  )
  .version("2.0.0-alpha.1");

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
          `  - ${m.id} (${m.tier}, ${Math.round(m.contextWindow / 1000)}k, effort: ${m.defaultEffort})`,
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
      if (!opts.staticOnly && (opts.scorerA || opts.scorerB || opts.broadModel)) {
        const models = flattenDiscoveredModels(await discoverLocalProviders());
        if (opts.scorerA) resolveExactModel(opts.scorerA, models, opts.effort);
        if (opts.scorerB) resolveExactModel(opts.scorerB, models, opts.effort);
        if (opts.broadModel) resolveExactModel(opts.broadModel, models, opts.effort);
      }

      let map: ReturnType<typeof MapSchema.parse> | undefined;
      try {
        const rawMap = await readFile(join(repo, "docs/health/map.json"), "utf8");
        map = MapSchema.parse(JSON.parse(rawMap));
      } catch {
        // Unmapped repo can still run --static-only cleanly
      }

      const outcome = await runAuditPipeline({
        repo,
        ref: opts.ref,
        runsDir: opts.runsDir,
        staticOnly: opts.staticOnly,
        map,
      });

      if (opts.json) {
        console.log(JSON.stringify(outcome, null, 2));
        return;
      }
      console.log(`Run ${outcome.runId} @ ${outcome.sha.slice(0, 9)}`);
      if (outcome.commitUrl) console.log(`Commit: ${outcome.commitUrl}`);
      console.log(`Static findings: ${outcome.staticDossier.findings.length}`);
      console.log(`Artifacts: ${outcome.runDir}`);
    },
  );

if (import.meta.main) {
  program.parseAsync(process.argv).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
