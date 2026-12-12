import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  watch,
} from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { type HealthMap, implicitModeCount } from "../core/schemas";
import { discoverLocalProviders, flattenDiscoveredModels } from "../discovery/providers";
import { recommendModels, resolveRunModels } from "../discovery/tiers";
import { EventLog } from "../engine/events";
import { selectScope } from "../engine/inputs";
import { runAuditPipeline } from "../engine/pipeline";
import { filterMapScope } from "../engine/pipeline-chunks";
import { LimitSchema, requestLimit } from "../engine/scheduler";
import { summarizeRunEvents } from "../engine/status";
import {
  compareScoreboards,
  defaultRunsDir,
  listRuns,
  loadRepoMap,
  loadRunDetail,
  resolveLatestRunId,
  resolveRepoSlug,
} from "../engine/store";
import { ensureWorkspaceArea } from "../engine/workspace-area";
import { filterSourceFiles, listTrackedFiles } from "../git/snapshot";
import { runStreamUrl, suitabilityWarnings } from "../shared/policy";
import { buildGraphifyHtml, graphifyHtmlPath, isGraphifyInstalled } from "./graphify";

export interface ServerOptions {
  repo: string;
  runsDir?: string;
  port?: number;
  uiDistDir?: string;
}

const LaunchRunSchema = z.object({
  ref: z.string().min(1).optional(),
  scorerA: z.string().min(1).optional(),
  scorerB: z.string().min(1).optional(),
  broadModel: z.string().min(1).nullable().optional(),
  effort: z.enum(["low", "medium", "high"]).optional(),
  areas: z.array(z.string().min(1)).optional(),
  angles: z.array(z.string().min(1)).optional(),
  staticOnly: z.boolean().default(false),
});

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function sseResponse(stream: ReadableStream<Uint8Array>): Response {
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    },
  });
}

/** Only loopback Host (blocks DNS rebinding) and same-origin browser calls (blocks cross-site run launches). */
function isLocalRequest(req: Request): boolean {
  const host = req.headers.get("host") ?? "";
  const origin = req.headers.get("origin");
  return /^(?:127\.0\.0\.1|localhost):\d+$/.test(host) && (!origin || origin === `http://${host}`);
}

/** A decoded run-path segment that could escape the runs dir. */
function unsafeSegment(seg: string): boolean {
  return seg.includes("\0") || seg.startsWith(".") || /[/\\]/.test(seg);
}

export function discoveryCriteria(map: HealthMap, tracked: readonly string[]) {
  const excluded = new Set(selectScope(map, tracked).excluded.map((c) => c.id));
  return map.criteria.map(({ id, area, angle, checks }) => ({
    area,
    angle,
    excluded: excluded.has(id),
    implicitModes: implicitModeCount(checks),
  }));
}

function streamDiscovery(repo: string): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      try {
        const map = await loadRepoMap(repo);
        const repoSlug = resolveRepoSlug(repo, map);
        send("init", { repo, repoSlug, hasMap: Boolean(map) });

        const providers = await discoverLocalProviders({
          onProviderStart: (provider, cli) => send("provider.probing", { provider, cli }),
          onProviderDone: (result) => send("provider.done", result),
        });
        const models = flattenDiscoveredModels(providers);
        const recommended = recommendModels(models);
        const warnings = recommended
          ? suitabilityWarnings(
              recommended.scorerA.model,
              recommended.scorerB.model,
              recommended.broad?.model,
            )
          : [];
        const effective = map ? ensureWorkspaceArea(map) : undefined;
        const criteria = effective
          ? discoveryCriteria(effective, filterSourceFiles(await listTrackedFiles(repo, "HEAD")))
          : undefined;
        const mapAreas = effective?.areas.map((a) => a.key) ?? [];
        const mapAngles = [...new Set((effective?.criteria ?? []).map((c) => c.angle))];
        send("discover.done", {
          providers,
          models,
          recommended,
          warnings,
          repo,
          repoSlug,
          hasMap: Boolean(map),
          criteria,
          areas: mapAreas,
          angles: mapAngles,
        });
      } catch (err) {
        send("error", { message: err instanceof Error ? err.message : String(err) });
      } finally {
        controller.close();
      }
    },
  });
  return sseResponse(stream);
}

function readAppendedChunk(filePath: string, offset: number): { text: string; nextOffset: number } {
  const size = statSync(filePath).size;
  if (size <= offset) return { text: "", nextOffset: offset };
  const buf = Buffer.allocUnsafe(size - offset);
  const fd = openSync(filePath, "r");
  try {
    const bytes = readSync(fd, buf, 0, buf.length, offset);
    return { text: buf.subarray(0, bytes).toString("utf8"), nextOffset: offset + bytes };
  } finally {
    closeSync(fd);
  }
}

function streamEventsFile(eventsPath: string): Response {
  const encoder = new TextEncoder();
  let watcher: ReturnType<typeof watch> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let byteOffset = 0;
      let remainder = "";
      let closed = false;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        watcher?.close();
        if (pollTimer) clearInterval(pollTimer);
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      const isTerminalLine = (line: string) =>
        line.includes('"type":"run.done"') || line.includes('"type":"run.failed"');

      const flush = () => {
        if (closed || !existsSync(eventsPath)) return;
        const { text, nextOffset } = readAppendedChunk(eventsPath, byteOffset);
        if (!text) return;
        byteOffset = nextOffset;
        const parts = (remainder + text).split(/\r?\n/);
        remainder = parts.pop() ?? "";
        for (const line of parts.filter(Boolean)) {
          controller.enqueue(encoder.encode(`data: ${line}\n\n`));
          if (isTerminalLine(line)) return cleanup();
        }
      };

      flush();
      if (!closed) {
        const dir = resolve(eventsPath, "..");
        if (existsSync(dir)) {
          watcher = watch(dir, () => flush());
        }
        let ticks = 0;
        pollTimer = setInterval(() => {
          flush();
          if (!closed && ++ticks % 10 === 0) {
            controller.enqueue(encoder.encode(": keepalive\n\n"));
          }
        }, 500);
      }
    },
    cancel() {
      watcher?.close();
      if (pollTimer) clearInterval(pollTimer);
    },
  });

  return sseResponse(stream);
}

const ControlSchema = z.object({ provider: z.string().min(1), limit: LimitSchema }).strict();

async function control(req: Request, runsDir: string, repo: string, id: string) {
  const body = ControlSchema.safeParse(await req.json().catch(() => null));
  const dir = join(runsDir, repo, id);
  const path = join(dir, "events.jsonl");
  if (
    !body.success ||
    !repo ||
    !id ||
    unsafeSegment(repo) ||
    unsafeSegment(id) ||
    id === "latest" ||
    ![join(runsDir, repo), dir, path].every((p) => existsSync(p) && !lstatSync(p).isSymbolicLink()) ||
    !lstatSync(path).isFile()
  )
    return json({ error: "Invalid control request" }, 400);
  const events = await new EventLog(path).readAll();
  const summary = summarizeRunEvents(events, repo, id);
  const { provider, limit } = body.data;
  if (
    !events.some((e) => e.type === "run.started" && e.repo === repo && e.runId === id) ||
    !["scoring", "checking"].includes(summary.phase) ||
    !Object.hasOwn(summary.providers, provider)
  )
    return json({ error: "Provider control unavailable" }, 409);
  requestLimit(dir, provider, limit);
  return json(body.data, 202);
}

async function history(runsDir: string, repo?: string) {
  const incomplete: (ReturnType<typeof summarizeRunEvents> & { repoSlug: string; streamUrl: string })[] = [];
  const runs = await listRuns(runsDir, repo, async (repoSlug, runId) => {
    const events = await new EventLog(join(runsDir, repoSlug, runId, "events.jsonl")).readAll();
    if (!events.length) return;
    const summary = summarizeRunEvents(events, repoSlug, runId);
    if (summary.state !== "done")
      incomplete.push({ ...summary, repoSlug, streamUrl: runStreamUrl(repoSlug, runId) });
  });
  incomplete.sort((a, b) => b.runId.localeCompare(a.runId));
  return json({
    runs,
    activeRuns: incomplete.filter((r) => r.state === "running"),
    stalledRuns: incomplete.filter((r) => r.state === "stalled"),
    failedRuns: incomplete.filter((r) => r.state === "failed"),
  });
}

async function handleLaunchRun(req: Request, repo: string, runsDir: string): Promise<Response> {
  const body = LaunchRunSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return json({ error: body.error.issues[0]?.message ?? "Invalid request" }, 400);

  const opts = body.data;
  const map = await loadRepoMap(repo);
  const repoSlug = resolveRepoSlug(repo, map);
  if (
    map &&
    (opts.areas?.length === 0 ||
      opts.angles?.length === 0 ||
      !filterMapScope(ensureWorkspaceArea(map), opts.areas, opts.angles)?.criteria.length)
  )
    return json({ error: "Empty audit scope" }, 400);
  const runId = new Date().toISOString().replace(/[:.]/g, "-");

  let resolved: Awaited<ReturnType<typeof resolveRunModels>>;
  try {
    resolved = await resolveRunModels(opts);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 400);
  }

  const streamUrl = runStreamUrl(repoSlug, runId);
  void runAuditPipeline({
    repo,
    ref: opts.ref,
    runsDir,
    runId,
    staticOnly: opts.staticOnly,
    map,
    areas: opts.areas,
    angles: opts.angles,
    ...resolved,
  }).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[run ${runId}] failed:`, message);
    const runDir = join(runsDir, repoSlug, runId);
    mkdirSync(runDir, { recursive: true });
    const eventsPath = join(runDir, "events.jsonl");
    if (!existsSync(eventsPath) || !readFileSync(eventsPath, "utf8").includes('"type":"run.failed"')) {
      new EventLog(eventsPath).emit({ type: "run.failed", at: new Date().toISOString(), error: message });
    }
  });

  return json({ runId, repoSlug, streamUrl });
}

async function handleStreamRoute(runsDir: string, repoSlug: string, rawRunId: string): Promise<Response> {
  const runId = rawRunId === "latest" ? await resolveLatestRunId(runsDir, repoSlug) : rawRunId;
  if (!runId) return json({ error: "Run not found" }, 404);
  const runDir = join(runsDir, repoSlug, runId);
  const eventsPath = join(runDir, "events.jsonl");
  if (!existsSync(runDir) && !existsSync(eventsPath)) return json({ error: "Run not found" }, 404);
  return streamEventsFile(eventsPath);
}

async function handleCompareRoute(
  runsDir: string,
  repoSlug: string,
  baseId: string,
  headId: string,
): Promise<Response> {
  const [base, head] = await Promise.all([
    loadRunDetail(runsDir, repoSlug, baseId),
    loadRunDetail(runsDir, repoSlug, headId),
  ]);
  if (!base?.scoreboard || !head?.scoreboard) return json({ error: "Run not found" }, 404);
  return json(compareScoreboards(baseId, base.scoreboard, headId, head.scoreboard));
}

async function handleRunItemRoutes(pathname: string, runsDir: string): Promise<Response | null> {
  if (pathname.split("/").some((p) => unsafeSegment(decodeURIComponent(p)))) {
    return json({ error: "Invalid run path" }, 400);
  }
  const streamMatch = pathname.match(/^\/api\/runs\/([^/]+)\/([^/]+)\/stream$/);
  if (streamMatch?.[1] && streamMatch[2]) {
    return handleStreamRoute(runsDir, decodeURIComponent(streamMatch[1]), decodeURIComponent(streamMatch[2]));
  }
  const compareMatch = pathname.match(/^\/api\/runs\/([^/]+)\/([^/]+)\/compare\/([^/]+)$/);
  if (compareMatch?.[1] && compareMatch[2] && compareMatch[3]) {
    return handleCompareRoute(
      runsDir,
      decodeURIComponent(compareMatch[1]),
      decodeURIComponent(compareMatch[2]),
      decodeURIComponent(compareMatch[3]),
    );
  }
  const detailMatch = pathname.match(/^\/api\/runs\/([^/]+)\/([^/]+)$/);
  if (detailMatch?.[1] && detailMatch[2]) {
    const detail = await loadRunDetail(
      runsDir,
      decodeURIComponent(detailMatch[1]),
      decodeURIComponent(detailMatch[2]),
    );
    return detail ? json(detail) : json({ error: "Run not found" }, 404);
  }
  return null;
}

async function handleGraphifyRoutes(
  req: Request,
  pathname: string,
  repo: string,
  runsDir: string,
): Promise<Response | null> {
  if (!pathname.startsWith("/api/graphify")) return null;
  const repoSlug = resolveRepoSlug(repo, await loadRepoMap(repo));
  const htmlPath = graphifyHtmlPath(runsDir, repoSlug);
  if (pathname === "/api/graphify/status" && req.method === "GET") {
    return json({ available: isGraphifyInstalled() });
  }
  if (pathname === "/api/graphify" && req.method === "POST") {
    const outcome = await buildGraphifyHtml(repo, runsDir, repoSlug);
    if (!outcome.ok) return json({ error: outcome.error }, 500);
    return json({ ok: true, url: "/api/graphify/view" });
  }
  if (pathname === "/api/graphify/view" && req.method === "GET") {
    const file = Bun.file(htmlPath);
    if (!(await file.exists())) return json({ error: "Graph not built yet" }, 404);
    return new Response(file, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "sandbox allow-scripts",
      },
    });
  }
  return null;
}

async function handleApi(req: Request, url: URL, repo: string, runsDir: string): Promise<Response | null> {
  const { pathname } = url;
  const graphifyRes = await handleGraphifyRoutes(req, pathname, repo, runsDir);
  if (graphifyRes) return graphifyRes;
  if (pathname === "/api/discover/stream" && req.method === "GET") return streamDiscovery(repo);
  if (pathname === "/api/runs" && req.method === "GET") {
    const repoParam = url.searchParams.get("repo") ?? undefined;
    if (repoParam && unsafeSegment(repoParam)) return json({ error: "Invalid repo" }, 400);
    return history(runsDir, repoParam);
  }
  const match = pathname.match(/^\/api\/runs\/([^/]+)\/([^/]+)\/limit$/);
  if (req.method === "POST" && match?.[1] && match[2])
    return control(req, runsDir, decodeURIComponent(match[1]), decodeURIComponent(match[2]));
  if (pathname === "/api/runs" && req.method === "POST") {
    return handleLaunchRun(req, repo, runsDir);
  }
  if (req.method === "GET") {
    return handleRunItemRoutes(pathname, runsDir);
  }
  return null;
}

/** Start the local HTTP + SSE server for live audit streaming and run exploration. */
export function startUiServer(opts: ServerOptions): ReturnType<typeof Bun.serve> {
  const repo = resolve(opts.repo);
  const runsDir = opts.runsDir ?? defaultRunsDir();
  const uiDistDir = opts.uiDistDir ?? resolve(import.meta.dir, "../../ui/dist");

  return Bun.serve({
    port: opts.port ?? 4173,
    hostname: "127.0.0.1",
    idleTimeout: 255,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname.startsWith("/api/")) {
        if (!isLocalRequest(req)) return json({ error: "Forbidden" }, 403);
        try {
          decodeURIComponent(url.pathname);
        } catch {
          return json({ error: "Invalid path" }, 400);
        }
        const res = await handleApi(req, url, repo, runsDir);
        return res ?? json({ error: "Not found" }, 404);
      }

      return serveBundle(uiDistDir, url);
    },
  });
}

async function serveBundle(uiDistDir: string, url: URL) {
  const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
  const filePath = join(uiDistDir, rel);
  const file = Bun.file(filePath);
  const html = { headers: { "cache-control": "no-cache" } };
  if (await file.exists()) return new Response(file, rel.endsWith(".html") ? html : undefined);
  if (rel.startsWith("assets/")) return new Response("Asset not found", { status: 404 });

  const fallback = Bun.file(join(uiDistDir, "index.html"));
  if (await fallback.exists()) return new Response(fallback, html);
  return new Response("UI bundle not built. Run `bun run ui:build`.", { status: 404 });
}
