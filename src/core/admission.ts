export type Backoff = "throttle" | "timeout";
type Pressure = "memory" | "load" | null;

export function hostPressure(memoryLevel: number, load: number[], cpus: number): Pressure {
  if (memoryLevel >= 2) return "memory";
  return (load[0] ?? 0) > cpus && (load[1] ?? 0) > cpus ? "load" : null;
}

/** One FIFO per provider. Only successful calls admitted after a cooldown grow the window. */
export class Admission {
  private waiting: Array<() => void> = [];
  private active = 0;
  private window = Infinity;
  private until = 0;
  private cause: Backoff | null = null;
  private pressure: Pressure = null;
  private requested: number | null = null;
  private hostLimit = Infinity;

  configure(requested: number | null, pressure: Pressure, demand: number) {
    this.requested = requested;
    if (!pressure) this.hostLimit = Infinity;
    else if (!this.pressure) this.hostLimit = Math.max(1, Math.floor((this.active || demand) / 2));
    this.pressure = pressure;
  }

  enqueue(start: () => void) {
    this.waiting.push(start);
  }

  finish(now: number, started: number, ok: boolean, cause?: Backoff) {
    if (cause) {
      this.window = Math.max(1, Math.floor(Math.min(this.active, this.window) / 2));
      this.until = now + 2000;
      this.cause = cause;
    } else if (ok && started >= this.until) {
      this.window++;
    }
    this.active--;
  }

  pump(now: number) {
    const ceiling = Math.min(this.requested ?? Infinity, this.hostLimit, this.window);
    const limit = now < this.until ? 0 : ceiling;
    while (this.waiting.length && this.active < limit) {
      this.active++;
      this.waiting.shift()?.();
    }
    return {
      active: this.active,
      queued: this.waiting.length,
      requested: this.requested,
      limit: Number.isFinite(limit) ? limit : null,
      reason:
        now < this.until
          ? this.cause
          : !Number.isFinite(limit)
            ? null
            : limit === this.hostLimit
              ? this.pressure
              : limit === this.window
                ? this.cause
                : ("user" as const),
      backoffUntil: now < this.until ? this.until : null,
    };
  }
}
