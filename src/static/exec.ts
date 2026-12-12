import { spawn, spawnSync } from "node:child_process";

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

const liveGroups = new Set<number>();
const shutdownHooks = new Set<() => void>();
let shuttingDown = false;

function runShutdownCleanup(): void {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const pid of liveGroups) killProcessGroup(pid);
  liveGroups.clear();
  for (const hook of shutdownHooks) {
    try {
      hook();
    } catch {
      // best effort during shutdown
    }
  }
}

process.on("exit", runShutdownCleanup);
for (const [sig, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
  ["SIGHUP", 129],
] as const) {
  process.once(sig, () => {
    runShutdownCleanup();
    process.exit(code);
  });
}

/** Register a synchronous cleanup callback to run on process exit or SIGINT/SIGTERM/SIGHUP. */
export function registerShutdownHook(hook: () => void): void {
  shutdownHooks.add(hook);
}

/** Synchronous argv command execution for signal/exit cleanup paths (no shell interpolation). */
export function runCommandSync(
  argv: readonly string[],
  opts: { cwd?: string; timeoutMs?: number } = {},
): void {
  const [cmd, ...args] = argv;
  if (!cmd) return;
  spawnSync(cmd, args, {
    cwd: opts.cwd,
    stdio: "ignore",
    timeout: opts.timeoutMs ?? 5_000,
    killSignal: "SIGKILL",
  });
}

const SECRET_RE =
  /(?:https?:\/\/[^/\s:@]+:[^/\s@]+@|(?:Bearer|Basic)\s+[A-Za-z0-9._+/=-]+|(?<![a-z0-9])sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]+|(?:api_?key|token|secret|password)\s*[:=]\s*["']?[^\s'",}]+["']?)/gi;

const SECRET_ENV_KEY_RE = /(?:KEY|TOKEN|SECRET|PASSWORD|PASS|CREDENTIAL)/i;

function collectSecretEnvValues(env: Record<string, string | undefined>): string[] {
  const vals: string[] = [];
  for (const [k, v] of Object.entries(env)) {
    if (v && v.length >= 8 && SECRET_ENV_KEY_RE.test(k)) vals.push(v);
  }
  return vals;
}

function redactSecrets(text: string, env: Record<string, string | undefined> = process.env): string {
  const secrets = collectSecretEnvValues(env);
  const mask = (value: string) => {
    for (const secret of secrets) value = value.replaceAll(secret, "[REDACTED]");
    return value.replace(SECRET_RE, (match, offset: number) =>
      /(?:^|\W)PER_$/.test(value.slice(Math.max(0, offset - 5), offset)) && /^TOKEN\s*=\s*\d+;?$/.test(match)
        ? match
        : "[REDACTED]",
    );
  };
  // Decode before masking: Codex JSONL and Claude envelopes contain a second JSON document.
  function clean(value: string, depth: number): string {
    if (depth < 4 && /^\s*[[{]/.test(value)) {
      try {
        let changed = false;
        let unsafeKey = false;
        const parsed = JSON.parse(value, (key, v) => {
          if (mask(key) !== key) unsafeKey = true;
          if (typeof v !== "string") return v;
          const result = /^(?:api_?key|token|secret|password)$/i.test(key)
            ? "[REDACTED]"
            : clean(v, depth + 1);
          if (result !== v) changed = true;
          return result;
        });
        if (unsafeKey) return "[REDACTED]";
        const encoded = changed ? JSON.stringify(parsed) : value;
        if (secrets.some((secret) => encoded.includes(secret))) return "[REDACTED]";
        return encoded;
      } catch {
        // JSONL, mixed diagnostics or truncated output.
      }
    }
    return mask(value);
  }
  if (/^\s*[[{]/.test(text)) {
    try {
      JSON.parse(text);
      return clean(text, 0);
    } catch {
      /* multiple records */
    }
  }
  for (const secret of secrets) if (secret.includes("\n")) text = text.replaceAll(secret, "[REDACTED]");
  return text
    .split("\n")
    .map((line) => clean(line, 0))
    .join("\n");
}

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
    const childEnv = opts.env ? { ...process.env, ...opts.env } : process.env;
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: childEnv,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    if (child.pid) liveGroups.add(child.pid);
    const maxBytes = 64 * 1024 * 1024;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let overflowed = false;
    let timedOut = false;
    let settled = false;

    const finish = (exitCode: number | null, errMsg?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.pid) liveGroups.delete(child.pid);
      const stdout = redactSecrets(Buffer.concat(stdoutChunks).toString("utf8"), childEnv);
      const rawStderr = redactSecrets(errMsg ?? Buffer.concat(stderrChunks).toString("utf8"), childEnv);
      resolve({
        exitCode: timedOut || overflowed ? null : exitCode,
        stdout,
        stderr: timedOut
          ? `exceeded ${Math.round(timeoutMs / 1000)}s`
          : overflowed
            ? "output exceeded 64MB cap"
            : rawStderr,
        timedOut,
        durationMs: Math.round(performance.now() - start),
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child.pid);
    }, timeoutMs);

    const pushBounded = (chunks: Buffer[], chunk: Buffer, cur: number): number => {
      const next = cur + chunk.length;
      if (next > maxBytes) {
        overflowed = true;
        killProcessGroup(child.pid);
        return cur;
      }
      chunks.push(chunk);
      return next;
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBytes = pushBounded(stdoutChunks, chunk, stdoutBytes);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBytes = pushBounded(stderrChunks, chunk, stderrBytes);
    });
    child.on("error", (err) => finish(null, err.message));
    child.on("close", (code) => finish(code));

    child.stdin?.on("error", () => {});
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
