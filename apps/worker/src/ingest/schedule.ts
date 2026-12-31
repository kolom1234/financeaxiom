import type { IngestQueueMessage } from "../types";
import { TRACKED_COMPANIES } from "./trackedCompanies";
import { MACRO_SOURCES } from "./types";

/** Cron expressions must match apps/worker/wrangler.toml [triggers]. */
export const CRON = {
  /** Every tracked issuer every 10 minutes: one paced submissions request each. Also starts the health watch. */
  sec: "*/10 * * * *",
  macro: "0 */3 * * *",
  /** Daily database backup, half an hour after a macro run so that it holds that run's data (03:30 in Korea). */
  backup: "30 18 * * *"
} as const;

/**
 * Messages for a cron tick. An unknown/empty cron (manual trigger) enqueues
 * every job.
 */
export function buildScheduledMessages(
  cron: string | undefined,
  runId: string
): { ingest: IngestQueueMessage[] } {
  const all = !cron;
  const ingest: IngestQueueMessage[] = [];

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
  if (all || cron === CRON.backup) {
    ingest.push({ job: "BACKUP_DB", run_id: runId, params: {} });
  }
  return { ingest };
}
