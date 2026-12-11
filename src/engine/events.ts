import { appendFile, readFile } from "node:fs/promises";
import { type AuditEvent, AuditEventSchema } from "../core/schemas";

export class EventLog {
  constructor(private readonly filePath: string) {}

  async emit(event: AuditEvent): Promise<void> {
    const validated = AuditEventSchema.parse(event);
    await appendFile(this.filePath, `${JSON.stringify(validated)}\n`, "utf8");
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
