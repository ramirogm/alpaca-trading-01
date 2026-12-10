import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface LogEvent {
  readonly ts: string;
  readonly runId: string;
  readonly event: string;
  readonly [key: string]: unknown;
}

/**
 * Structured run log. Every event is printed as one JSON line on stdout and kept
 * in memory; at the end of the run the whole record is written to
 * <logDir>/<trading date>/<runId>.json.
 */
export class RunLogger {
  readonly runId: string;
  private readonly events: LogEvent[] = [];

  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly sink: ((line: string) => void) | null = (line) => {
      console.log(line);
    },
  ) {
    this.runId = `run-${now().toISOString().replace(/[:.]/g, "-")}`;
  }

  log(event: string, data: Record<string, unknown> = {}): void {
    const entry: LogEvent = { ts: this.now().toISOString(), runId: this.runId, event, ...data };
    this.events.push(entry);
    this.sink?.(JSON.stringify(entry));
  }

  all(): readonly LogEvent[] {
    return this.events;
  }

  async writeRecord(logDir: string, dateFolder: string, summary: Record<string, unknown>): Promise<string> {
    const dir = join(logDir, dateFolder);
    await mkdir(dir, { recursive: true });
    const file = join(dir, `${this.runId}.json`);
    await writeFile(file, `${JSON.stringify({ runId: this.runId, summary, events: this.events }, null, 2)}\n`, "utf8");
    return file;
  }
}
