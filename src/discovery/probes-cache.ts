import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { DiscoveredModel } from "../shared/types";
import { buildDiscoveredModel, isCodeCapableModel, probeJsonSettingsModels, readTextSafe } from "./probes";

const CodexCacheSchema = z.object({
  models: z
    .array(
      z.object({
        slug: z.string().min(1),
        visibility: z.string().optional(),
        context_window: z.number().int().positive().optional(),
      }),
    )
    .default([]),
});

const ClaudeCatalogSchema = z.object({
  catalog: z
    .object({
      config: z
        .object({
          models: z
            .array(
              z.object({
                id: z.string().min(1),
                context_window: z.number().int().positive().optional(),
              }),
            )
            .default([]),
        })
        .optional(),
    })
    .optional(),
});

async function readLatestClaudeCatalog(
  configDir: string,
  providerKey: string,
  instancePrefix?: string,
  env?: Record<string, string>,
): Promise<DiscoveredModel[]> {
  const dir = join(configDir, "cache/model-catalog");
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  const withMtime = await Promise.all(
    files.map(async (f) => {
      const full = join(dir, f);
      const st = await stat(full).catch(() => null);
      return { full, mtimeMs: st?.mtimeMs ?? 0 };
    }),
  );
  withMtime.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const entry of withMtime.slice(0, 3)) {
    const raw = await readTextSafe(entry.full);
    if (!raw) continue;
    try {
      const parsed = ClaudeCatalogSchema.safeParse(JSON.parse(raw));
      const list = parsed.success ? (parsed.data.catalog?.config?.models ?? []) : [];
      if (list.length > 0) {
        return list
          .filter((m) => isCodeCapableModel(m.id))
          .map((m) =>
            buildDiscoveredModel({
              cliModel: m.id,
              provider: providerKey,
              cli: "claude",
              instancePrefix,
              contextWindow: m.context_window,
              env,
            }),
          );
      }
    } catch {
      // try next catalog file
    }
  }
  return [];
}

export async function probeClaudeModels(
  configDir = join(homedir(), ".claude"),
  providerKey = "anthropic",
  instancePrefix?: string,
  env?: Record<string, string>,
): Promise<DiscoveredModel[]> {
  const fromCatalog = await readLatestClaudeCatalog(configDir, providerKey, instancePrefix, env);
  if (fromCatalog.length > 0) return fromCatalog;
  return probeJsonSettingsModels({
    settingsPath: join(configDir, "settings.json"),
    provider: providerKey,
    cli: "claude",
    envVar: instancePrefix ? undefined : "ANTHROPIC_MODEL",
    instancePrefix,
    env,
  });
}

export async function probeCodexModels(
  codexHome = join(homedir(), ".codex"),
  providerKey = "openai",
  instancePrefix?: string,
  env?: Record<string, string>,
): Promise<DiscoveredModel[]> {
  const cacheRaw = await readTextSafe(join(codexHome, "models_cache.json"));
  if (cacheRaw) {
    try {
      const parsed = CodexCacheSchema.safeParse(JSON.parse(cacheRaw));
      if (parsed.success) {
        const listed = parsed.data.models.filter(
          (m) => m.visibility === "list" && isCodeCapableModel(m.slug),
        );
        if (listed.length > 0) {
          return listed.map((m) =>
            buildDiscoveredModel({
              cliModel: m.slug,
              provider: providerKey,
              cli: "codex",
              instancePrefix,
              contextWindow: m.context_window,
              env,
            }),
          );
        }
      }
    } catch {
      // fall through to config.toml
    }
  }

  const found = new Set<string>();
  const toml = await readTextSafe(join(codexHome, "config.toml"));
  const match = toml?.match(/^\s*model\s*=\s*"([^"]+)"/m);
  if (match?.[1]) found.add(match[1]);
  return [...found].map((cliModel) =>
    buildDiscoveredModel({ cliModel, provider: providerKey, cli: "codex", instancePrefix, env }),
  );
}
