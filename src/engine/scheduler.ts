import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { type Backoff, createAdmission, hostPressure } from "../core/admission";
import type { EventLog } from "./events";

export const LimitSchema = z.number().int().positive().safe().nullable();

function controlPath(dir: string, provider: string) {
  return join(dir, `limit-${createHash("sha256").update(provider).digest("hex")}.json`);
}

export function requestLimit(dir: string, provider: string, limit: number | null) {
  const path = controlPath(dir, provider);
  const temp = path + crypto.randomUUID();
  writeFileSync(temp, JSON.stringify(limit), { flag: "wx" });
  renameSync(temp, path);
}

function readLimit(path: string) {
  try {
    return LimitSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return null;
  }
}

function pressure() {
  const level =
    process.platform === "darwin"
      ? Number(
          Bun.spawnSync(["/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"]).stdout.toString(),
        )
      : 0;
  return hostPressure(level, loadavg(), cpus().length);
}

/** Scoped to one run, including the transition from scoring to checking. */
export class Scheduler {
  private queues = new Map<string, { queue: ReturnType<typeof createAdmission>; previous?: string }>();
  constructor(
    private dir: string,
    private events: EventLog,
  ) {}

  async stage<T>(jobs: T[], providerOf: (job: T) => string, work: (job: T) => Promise<void>) {
    const demand = new Map<string, number>();
    for (const job of jobs) {
      const provider = providerOf(job);
      if (!this.queues.has(provider)) this.queues.set(provider, { queue: createAdmission() });
      demand.set(provider, (demand.get(provider) ?? 0) + 1);
    }
    const refresh = () => {
      const host = pressure();
      for (const [provider, entry] of this.queues) {
        entry.queue.configure(readLimit(controlPath(this.dir, provider)), host, demand.get(provider) ?? 0);
        this.pump(provider);
      }
    };
    refresh();
    const timer = setInterval(refresh, 1000);
    try {
      const results = await Promise.allSettled(jobs.map(work));
      const failed = results.find((r) => r.status === "rejected");
      if (failed) throw failed.reason;
    } finally {
      clearInterval(timer);
    }
  }

  private pump(provider: string) {
    const entry = this.queues.get(provider);
    if (!entry) throw Error("Unknown provider");
    const state = entry.queue.pump(Date.now());
    const key = JSON.stringify(state);
    if (entry.previous === key) return;
    entry.previous = key;
    this.events.emit({ type: "provider.state", at: new Date().toISOString(), provider, ...state });
  }

  acquire(provider: string) {
    return new Promise<(ok: boolean, cause?: Backoff) => void>((resolve) => {
      const entry = this.queues.get(provider);
      if (!entry) throw Error("Unknown provider");
      entry.queue.enqueue(() => {
        const start = Date.now();
        resolve((ok, cause) => {
          entry.queue.finish(Date.now(), start, ok, cause);
          this.pump(provider);
        });
      });
      this.pump(provider);
    });
  }
}
