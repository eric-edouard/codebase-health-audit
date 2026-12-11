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

/** Run an argv command cleanly (no shell injection) with timeout & kill. */
export async function runCommand(argv: readonly string[], opts: ExecOptions = {}): Promise<ExecResult> {
  const start = performance.now();
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const proc = Bun.spawn([...argv], {
    cwd: opts.cwd,
    env: opts.env ? { ...process.env, ...opts.env } : process.env,
    stdin: opts.stdin !== undefined ? new Response(opts.stdin) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill("SIGKILL");
    } catch {
      // already exited
    }
  }, timeoutMs);

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);

  return {
    exitCode: timedOut ? null : exitCode,
    stdout,
    stderr: timedOut ? `exceeded ${Math.round(timeoutMs / 1000)}s` : stderr,
    timedOut,
    durationMs: Math.round(performance.now() - start),
  };
}

/** Bounded-concurrency parallel pool — fixes serial execution bottlenecks without overloading CPU. */
export async function runPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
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
