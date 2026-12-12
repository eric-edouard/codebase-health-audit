export type Backoff = "throttle" | "timeout";
type Pressure = "memory" | "load" | null;

export function hostPressure(memoryLevel: number, load: number[], cpus: number): Pressure {
  if (memoryLevel >= 2) return "memory";
  return (load[0] ?? 0) > cpus && (load[1] ?? 0) > cpus ? "load" : null;
}

/** One FIFO per provider. Only successful calls admitted after a cooldown grow the window. */
export function createAdmission() {
  const waiting: Array<() => void> = [];
  let active = 0;
  let window = Infinity;
  let until = 0;
  let lastCause: Backoff | null = null;
  let host: Pressure = null;
  let requestedLimit: number | null = null;
  let hostLimit = Infinity;

  function configure(requested: number | null, pressure: Pressure, demand: number) {
    requestedLimit = requested;
    if (!pressure) hostLimit = Infinity;
    else if (!host) hostLimit = Math.max(1, Math.floor((active || demand) / 2));
    host = pressure;
  }

  function enqueue(start: () => void) {
    waiting.push(start);
  }

  function finish(now: number, started: number, ok: boolean, cause?: Backoff) {
    if (cause) {
      window = Math.max(1, Math.floor(Math.min(active, window) / 2));
      until = now + 2000;
      lastCause = cause;
    } else if (ok && started >= until) {
      window++;
    }
    active--;
  }

  function reason(limit: number) {
    if (!Number.isFinite(limit)) return null;
    if (limit === 0 || limit === window) return lastCause;
    if (limit === hostLimit) return host;
    return "user" as const;
  }

  function pump(now: number) {
    const ceiling = Math.min(requestedLimit ?? Infinity, hostLimit, window);
    const limit = now < until ? 0 : ceiling;
    while (waiting.length && active < limit) {
      active++;
      waiting.shift()?.();
    }
    return {
      active,
      queued: waiting.length,
      requested: requestedLimit,
      limit: Number.isFinite(limit) ? limit : null,
      reason: reason(limit),
      backoffUntil: now < until ? until : null,
    };
  }
  return { configure, enqueue, finish, pump };
}
