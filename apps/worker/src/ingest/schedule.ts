import type { IngestQueueMessage } from "../types";
import { TRACKED_COMPANIES } from "./trackedCompanies";
import { MACRO_SOURCES } from "./types";

/** Cron expressions must match apps/worker/wrangler.toml [triggers]. */
export const CRON = {
  sec: "*/2 * * * *",
  gdelt: "*/5 * * * *",
  macro: "0 */3 * * *",
  retention: "17 4 * * *"
} as const;

/**
 * Messages for a cron tick. An unknown/empty cron (manual trigger) enqueues
 * every ingest job but not retention.
 */
export function buildScheduledMessages(
  cron: string | undefined,
  runId: string
): { ingest: IngestQueueMessage[] } {
  const all = !cron;
  const ingest: IngestQueueMessage[] = [];

  if (all || cron === CRON.gdelt) {
    ingest.push({ job: "INGEST_GDELT", run_id: runId, params: {} });
  }
  if (all || cron === CRON.sec) {
    for (const company of TRACKED_COMPANIES.filter((entry) => entry.secFilings)) {
      ingest.push({ job: "INGEST_SEC", run_id: runId, params: { cik: company.cik } });
    }
  }
  if (all || cron === CRON.macro) {
    for (const source of MACRO_SOURCES) {
      ingest.push({ job: "INGEST_MACRO", run_id: runId, params: { source } });
    }
  }
  if (cron === CRON.retention) {
    ingest.push({ job: "MAINTENANCE_RETENTION", run_id: runId, params: {} });
  }
  return { ingest };
}
