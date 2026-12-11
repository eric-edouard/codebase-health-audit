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
      return raw
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => AuditEventSchema.parse(JSON.parse(line)));
    } catch {
      return [];
    }
  }
}
