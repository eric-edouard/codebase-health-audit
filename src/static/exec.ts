import { spawn } from "node:child_process";

interface ExecOptions {
  cwd?: string;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  stdin?: string;
}

interface ExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

// Detached children leave the terminal's process group, so Ctrl-C (snapshot.ts exits on SIGINT) must kill them here.
const liveGroups = new Set<number>();
process.on("exit", () => {
  for (const pid of liveGroups) killProcessGroup(pid);
});

function killProcessGroup(pid: number | undefined): void {
  if (!pid) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already exited
    }
  }
}

/** Run an argv command cleanly (no shell injection) with detached process-group kill on timeout. */
export async function runCommand(argv: readonly string[], opts: ExecOptions = {}): Promise<ExecResult> {
  const start = performance.now();
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const [cmd, ...args] = argv;
  if (!cmd) {
    return { exitCode: 1, stdout: "", stderr: "empty command", timedOut: false, durationMs: 0 };
  }

  return new Promise<ExecResult>((resolve) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ? { ...process.env, ...opts.env } : process.env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    if (child.pid) liveGroups.add(child.pid);
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;
    let settled = false;

    const finish = (exitCode: number | null, errMsg?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.pid) liveGroups.delete(child.pid);
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const rawStderr = errMsg ?? Buffer.concat(stderrChunks).toString("utf8");
      resolve({
        exitCode: timedOut ? null : exitCode,
        stdout,
        stderr: timedOut ? `exceeded ${Math.round(timeoutMs / 1000)}s` : rawStderr,
        timedOut,
        durationMs: Math.round(performance.now() - start),
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child.pid);
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.on("error", (err) => finish(null, err.message));
    child.on("close", (code) => finish(code));

    if (opts.stdin !== undefined) {
      child.stdin?.end(opts.stdin);
    } else {
      child.stdin?.end();
    }
  });
}

/** Bounded-concurrency parallel pool — fixes serial execution bottlenecks without overloading CPU. */
export async function runPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let cursor = 0;
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));

  async function next(): Promise<void> {
    while (cursor < items.length) {
      const idx = cursor++;
      const item = items[idx];
      if (item !== undefined) {
        results[idx] = await worker(item, idx);
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => next()));
  return results;
}
