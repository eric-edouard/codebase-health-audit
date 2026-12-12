import type { JobLive, LiveStreamState } from "../../../src/shared/live-progress";
import type { AuditEvent } from "../../../src/shared/types";

export type ExecutionJob = Omit<JobLive, "status"> & { status: JobLive["status"] | "queued" };

// Only project queued calls when the worker's plan matches its announced chunks.
export function executionJobs(live: LiveStreamState, events: AuditEvent[]): ExecutionJob[] {
  const recorded = Object.values(live.jobs);
  const slots = live.activeSlots;
  if (live.terminal || !slots?.length || live.expectedScorerCalls !== live.totalChunks * slots.length)
    return recorded;
  const jobs: ExecutionJob[] = [];
  for (const e of events) {
    if (e.type !== "area.split") continue;
    for (const chunk of e.chunks)
      for (const slot of slots) {
        const key = `${chunk.id}:${slot}`;
        jobs.push(
          live.jobs[key] ?? {
            key,
            kind: "scorer",
            area: e.area,
            slot,
            status: "queued",
            model: (slot === "a" ? live.models?.scorerA : live.models?.scorerB) ?? "",
            detail: `${chunk.fileCount} files`,
          },
        );
      }
  }
  const keys = new Set(jobs.map((j) => j.key));
  return keys.size === live.expectedScorerCalls &&
    recorded.every((j) => j.kind !== "scorer" || keys.has(j.key))
    ? [...jobs, ...recorded.filter((j) => j.kind !== "scorer")]
    : recorded;
}
