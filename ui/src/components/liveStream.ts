import { type AuditEvent, AuditEventSchema } from "../../../src/core/events-schema";
import { applyLiveEvent, initialLiveState, type LiveStreamState } from "../../../src/shared/live-progress";
import { runStreamUrl } from "../../../src/shared/policy";

const keptEvents = new Set<AuditEvent["type"]>([
  "cell.state",
  "phase.changed",
  "area.split",
  "scorer.done",
  "checker.done",
  "broad.done",
]);

function parseEvent(data: string) {
  try {
    const raw = JSON.parse(data);
    const event = AuditEventSchema.safeParse(raw);
    if (event.success && Number.isFinite(Date.parse(event.data.at))) return event.data;
  } catch {
    return;
  }
}
export function followRun(
  repo: string,
  id: string,
  update: (live: LiveStreamState, evidence: AuditEvent[]) => void,
  status: (message: string) => void,
  onRun: (id: string, done: boolean) => void,
) {
  let source: EventSource | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let delay = 1000;
  function resolve(runId: string) {
    if (id === "latest") {
      id = runId;
      onRun(id, false);
    }
    if (id === runId) return true;
    close();
    status("Run mismatch");
    return false;
  }
  function connect() {
    const stream = new EventSource(runStreamUrl(repo, id));
    source = stream;
    let state = initialLiveState();
    const evidence: AuditEvent[] = [];
    stream.onopen = () => {
      if (stream === source) status("Connected");
    };
    stream.onmessage = ({ data }) => {
      if (stream !== source) return;
      const ev = parseEvent(data);
      if (!ev) return;
      if (ev.type === "run.started" && !resolve(ev.runId)) return;
      state = applyLiveEvent(state, ev);
      if (keptEvents.has(ev.type)) evidence.push(ev);
      update(state, evidence);
      if (state.terminal) finish(state.terminal);
    };
    stream.onerror = () => {
      if (stream !== source) return;
      close();
      status("Disconnected. Retrying…");
      timer = setTimeout(connect, delay);
      delay = Math.min(15000, delay * 2);
    };
  }
  function finish(terminal: "done" | "failed") {
    close();
    status("Stream ended");
    if (terminal === "done" && id !== "latest") onRun(id, true);
  }
  function close() {
    clearTimeout(timer);
    source?.close();
    source = undefined;
  }
  connect();
  return close;
}
