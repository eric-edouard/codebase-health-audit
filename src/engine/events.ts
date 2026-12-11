import { appendFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { type AuditEvent, AuditEventSchema } from "../core/events-schema";

export class EventLog {
  constructor(private readonly filePath: string) {}

  /** Sync append keeps lines in emit order, even from un-awaited callbacks. */
  emit(event: AuditEvent): void {
    const validated = AuditEventSchema.parse(event);
    appendFileSync(this.filePath, `${JSON.stringify(validated)}\n`, "utf8");
  }

  async readAll(): Promise<AuditEvent[]> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const out: AuditEvent[] = [];
      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const parsed = AuditEventSchema.safeParse(JSON.parse(line));
          if (parsed.success) out.push(parsed.data);
        } catch {
          // skip truncated/corrupt JSONL line without losing valid events
        }
      }
      return out;
    } catch {
      return [];
    }
  }
}
