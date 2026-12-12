import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

// Keep staging on the same filesystem as dist. The running server reads index.html by path.
const root = import.meta.dir;
const stage = mkdtempSync(join(root, ".build-"));
const dist = join(root, "dist");
const assets = join(dist, "assets");
const index = join(dist, "index.html");
const lock = join(dist, ".publishing");
try {
  const build = Bun.spawnSync(
    ["bun", "run", "vite", "build", "--config", "ui/vite.config.ts", "--outDir", stage],
    { cwd: join(root, ".."), stdio: ["ignore", "inherit", "inherit"] },
  );
  if (build.exitCode !== 0) throw Error("Vite build failed");
  mkdirSync(assets, { recursive: true });
  mkdirSync(lock);
  try {
    const current = readdirSync(join(stage, "assets"));
    const existing = readdirSync(assets);
    const previous = existsSync(index) ? readFileSync(index, "utf8") : "";
    const page = readFileSync(join(stage, "index.html"), "utf8");
    const manifest = join(dist, ".assets.json");
    const saved = existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")) : null;
    const prior: string[] =
      saved?.page === previous ? (page === previous ? saved.prior : saved.current) : existing;
    for (const name of current) renameSync(join(stage, "assets", name), join(assets, name));
    writeFileSync(join(stage, "inventory"), JSON.stringify({ page, current, prior }));
    renameSync(join(stage, "inventory"), manifest);
    renameSync(join(stage, "index.html"), index);
    const keep = new Set([...current, ...prior]);
    for (const name of existing) if (!keep.has(name)) rmSync(join(assets, name));
  } finally {
    rmSync(lock, { recursive: true });
  }
} finally {
  rmSync(stage, { recursive: true, force: true });
}
