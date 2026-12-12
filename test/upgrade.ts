// Explicit integration fixture. Never point the old process at the user's HOME, PATH or runs.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../src/engine/events";

const root = mkdtempSync(join(tmpdir(), "audit-upgrade-"));
const repo = join(root, "fixture");
const runs = join(root, "runs", "fixture");
const bin = join(root, "bin");
const bun = process.execPath;
const env = {
  HOME: root,
  PATH: `${bin}:/usr/bin:/bin`,
  HEALTH_RUNS_DIR: join(root, "runs"),
  HEALTH_CONFIG: join(root, "models.json"),
};
const calls = new Map<string, string[]>();
const ready = Promise.withResolvers<void>();
const release = Promise.withResolvers<void>();
let hold = false;
const fake = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 60,
  async fetch(req) {
    const [, id, model] = new URL(req.url).pathname.split("/");
    assert(id && model);
    const jobs = calls.get(id) ?? [];
    jobs.push(model);
    calls.set(id, jobs);
    if (hold) {
      if ([...calls.values()].filter((v) => v.length === 2).length === 4) ready.resolve();
      await release.promise;
    }
    return Response.json({
      area: "workspace",
      grades: [{ id: "fixture", checks: { a: true, b: true, c: true }, why: "fixture", rows: [] }],
    });
  },
});
function run(cwd: string, ...cmd: string[]) {
  const r = Bun.spawnSync(cmd, { cwd, timeout: 30000 });
  assert.equal(r.exitCode, 0, r.stderr.toString());
}
function setup() {
  const archive = join(root, "old.tar");
  const explicit = process.argv[2];
  if (explicit) assert(/^[a-f0-9]{7,40}$/i.test(explicit), "Expected a commit SHA");
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args]);
    assert.equal(result.exitCode, 0, result.stderr.toString());
    return result.stdout.toString().trim();
  };
  const base = explicit ?? git("merge-base", "origin/main", "HEAD");
  const ref =
    !explicit && base === git("rev-parse", "HEAD") && !git("status", "--porcelain", "--", "ui", "src")
      ? `${base}^1`
      : base;
  const previous = git("rev-parse", "--verify", `${ref}^{commit}`);
  console.log("Upgrade from", previous);
  run(process.cwd(), "git", "archive", previous, "-o", archive);
  run(root, "tar", "xf", archive);
  symlinkSync(join(process.cwd(), "node_modules"), join(root, "node_modules"));
  run(root, bun, "run", "ui:build");
  mkdirSync(bin);
  mkdirSync(join(repo, "docs/health"), { recursive: true });
  writeFileSync(
    env.HEALTH_CONFIG,
    JSON.stringify({
      models: ["claude", "codex"].map((cli, i) => ({ cli, id: cli, provider: i ? "openai" : "anthropic" })),
    }),
  );
  for (const cli of ["claude", "codex"])
    writeFileSync(
      join(bin, cli),
      `#!/bin/sh
[ "$1" = --version ] && exit 0
cat >/dev/null
exec /usr/bin/curl -fsS "http://127.0.0.1:${fake.port}/$PPID/${cli}"
`,
      { mode: 0o755 },
    );
  writeFileSync(
    join(repo, "docs/health/map.json"),
    JSON.stringify({
      repo: "fixture",
      areas: [{ key: "workspace", scope: ["a.ts"] }],
      criteria: [
        {
          id: "fixture",
          area: "workspace",
          angle: "scale",
          question: "Fixture?",
          labels: { A: "a", B: "b", C: "c", D: "d", E: "e" },
          checks: ["A", "B", "C"].map((grade) => ({
            grade,
            id: grade.toLowerCase(),
            ask: "ok?",
            mode: "all",
          })),
        },
      ],
    }),
  );
  writeFileSync(join(repo, "a.ts"), "export const value = 1;");
  run(repo, "git", "init", "-q");
  run(repo, "git", "add", ".");
  run(
    repo,
    "git",
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.org",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "fixture",
  );
}
function audit() {
  return Bun.spawn(
    [
      bun,
      "src/cli/index.ts",
      "audit",
      repo,
      "--scorer-a",
      "claude",
      "--scorer-b",
      "codex",
      "--no-broad",
      "--json",
    ],
    { cwd: root, env, stderr: "inherit", stdout: "pipe" },
  );
}
// Associate fake CLI calls by their worker, independent of its isolated prompt directory.
function bindCalls(pid: number, id: string) {
  const jobs = calls.get(String(pid));
  assert(jobs);
  calls.delete(String(pid));
  calls.set(id, jobs);
}
async function control() {
  const proc = audit();
  assert.equal(await proc.exited, 0);
  const id = JSON.parse(await new Response(proc.stdout).text()).runId as string;
  bindCalls(proc.pid, id);
  return id;
}
async function result(id: string) {
  assert.deepEqual(calls.get(id)?.sort(), ["claude", "codex"]);
  const events = await new EventLog(join(runs, id, "events.jsonl")).readAll();
  const end = events.at(-1);
  assert(end?.type === "run.done" && end.passing === 1);
  assert.deepEqual(events.flatMap((e) => (e.type === "scorer.done" && e.ok ? [e.key] : [])).sort(), [
    "workspace:a",
    "workspace:b",
  ]);
  const board = await Bun.file(join(runs, id, "scoreboard.json")).json();
  return {
    criteria: board.criteria,
    fixes: board.fixPackets,
    passing: end.passing,
    counted: end.counted,
    unruled: end.unruled,
  };
}
async function verifyAsset(url: URL | string) {
  const response = await fetch(url);
  assert(response.ok && !response.headers.get("content-type")?.includes("html"));
  assert((await response.arrayBuffer()).byteLength > 0);
}
async function page(url: string) {
  const res = await fetch(url);
  assert.equal(res.url, url);
  const html = await res.text();
  const assets = [...html.matchAll(/"(\/assets\/[^"]+)"/g)].map((m) => new URL(String(m[1]), url));
  assert(assets.length >= 2);
  for (const asset of assets) await verifyAsset(asset);
  return html;
}
async function generations(previous: string[]) {
  const assets = () => readdirSync(join(root, "ui/dist/assets"));
  const current = assets();
  const page = join(root, "ui/index.html");
  const original = join(root, "ui/dist/index.html");
  const before = await Bun.file(original).text();
  const manifest = await Bun.file(join(root, "ui/dist/.assets.json")).json();
  assert.deepEqual(manifest.prior.sort(), previous.sort());
  writeFileSync(page, '<script type="module" src="/missing-entry.ts"></script>');
  assert.throws(() => run(root, bun, "run", "ui:build"));
  assert.equal(await Bun.file(original).text(), before);
  assert.deepEqual(assets(), current);
  writeFileSync(page, '<script type="module" src="/next.ts"></script>');
  writeFileSync(join(root, "ui/next.ts"), 'console.log("next")');
  run(root, bun, "run", "ui:build");
  const retained = assets();
  assert(retained.some((name) => !current.includes(name)));
  for (const name of current) assert.equal(retained.includes(name), manifest.current.includes(name));
}
async function upgrade() {
  setup();
  const seed = await control();
  const baseline = await result(await control());
  const server = Bun.spawn(
    [
      bun,
      "-e",
      'import {startUiServer} from "./src/server"; console.log(startUiServer({repo:"fixture",port:0}).port)',
    ],
    { cwd: root, env, stdout: "pipe", stderr: "inherit" },
  );
  let cli: ReturnType<typeof audit> | undefined;
  try {
    const port = new TextDecoder().decode((await server.stdout.getReader().read()).value).trim();
    const url = `http://127.0.0.1:${port}`;
    const history = async () => assert((await (await fetch(`${url}/api/runs`)).text()).includes(seed));
    await history();
    hold = true;
    const launch = await fetch(`${url}/api/runs`, {
      method: "POST",
      body: JSON.stringify({ scorerA: "claude", scorerB: "codex", broadModel: null }),
    });
    const ui = (await launch.json()) as { runId: string };
    assert(ui.runId);
    cli = audit();
    await Promise.race([
      ready.promise,
      Bun.sleep(15000).then(() => {
        throw Error("Fake scorers did not start");
      }),
    ]);
    const pending = readdirSync(runs).filter((id) => !calls.has(id) && id !== ui.runId);
    assert.equal(pending.length, 1);
    bindCalls(server.pid, ui.runId);
    bindCalls(cli.pid, String(pending[0]));
    const ids = [...calls.keys()].slice(-2);
    const urls = ids.map((id) => `${url}/?view=live&repo=fixture&run=${id}`);
    const old = await Promise.all(urls.map(page));
    const previous = readdirSync(join(root, "ui/dist/assets"));
    const streams = async (signal = AbortSignal.timeout(30000)) =>
      Promise.all(ids.map((id) => fetch(`${url}/api/runs/fixture/${id}/stream`, { signal })));
    const disconnect = new AbortController();
    for (const stream of await streams(disconnect.signal)) assert(stream.ok);
    disconnect.abort();
    rmSync(join(root, "ui/src"), { recursive: true });
    for (const path of [
      "ui/src",
      "ui/index.html",
      "ui/vite.config.ts",
      "ui/build.ts",
      "src/shared",
      "src/core",
      "package.json",
    ])
      cpSync(path, join(root, path), { recursive: true });
    run(root, bun, "run", "ui:build");
    await history();
    for (const [i, link] of urls.entries()) {
      const html = await page(link);
      assert.notEqual(html, old[i]);
      assert.equal(html, await Bun.file(join(root, "ui/dist/index.html")).text());
    }
    for (const name of previous) await verifyAsset(`${url}/assets/${name}`);
    assert.equal(server.exitCode, null);
    assert.equal(cli.exitCode, null);
    const replay = await streams();
    release.resolve();
    for (const [i, response] of replay.entries()) {
      const log = await response.text();
      assert(
        log.includes(`"runId":"${ids[i]}"`) && log.includes('"scorer.started"') && log.includes('"run.done"'),
      );
    }
    assert.equal(await cli.exited, 0);
    for (const id of ids) assert.deepEqual(await result(id), baseline);
    assert.equal(calls.size, 4);
    await generations(previous);
    await history();
    console.log(
      "Same server and CLI PIDs",
      server.pid,
      cli.pid,
      "runs",
      ids,
      "history and replay intact, one call per job, results match control",
    );
  } finally {
    release.resolve();
    if (cli?.exitCode === null) cli.kill();
    server.kill();
    await Promise.all([cli?.exited, server.exited]);
  }
}
try {
  await upgrade();
} finally {
  fake.stop(true);
  rmSync(root, { recursive: true, force: true });
}
