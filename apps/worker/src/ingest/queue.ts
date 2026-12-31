import { runBackup } from "../services/backup";
import { withDb, type PgClient } from "../services/db";
import { BACKUP_JOB, deliveredData, ingestJobKey, recordIngestAttempt, recordIngestSuccess } from "../services/ingestStatus";
import { describeError, logEvent } from "../services/log";
import type { Env, IngestQueueMessage, MacroSource } from "../types";
import { ingestBea } from "./sources/bea";
import { ingestBls } from "./sources/bls";
import { ingestEcb } from "./sources/ecb";
import { ingestEia } from "./sources/eia";
import { ingestFrb } from "./sources/frb";
import { ingestSec } from "./sources/sec";
import type { IngestContext, SourceRunResult } from "./sources/types";
import { ALLOWED_INGEST_JOBS, MACRO_SOURCES } from "./types";

const MACRO_RUNNERS: Record<MacroSource, (ctx: IngestContext) => Promise<SourceRunResult>> = {
  BLS: ingestBls,
  EIA: ingestEia,
  ECB: ingestEcb,
  FRB: ingestFrb,
  BEA: ingestBea
};

export function isIngestMessage(input: unknown): input is IngestQueueMessage {
  if (!input || typeof input !== "object") {
    return false;
  }
  const message = input as Partial<IngestQueueMessage>;
  return (
    typeof message.job === "string" &&
    ALLOWED_INGEST_JOBS.includes(message.job) &&
    typeof message.run_id === "string" &&
    !!message.params &&
    typeof message.params === "object"
  );
}

/** Keeps the job's status row. A failure here is logged only: the ingested data is already stored. */
async function recordStatus(client: PgClient, job: string, result: SourceRunResult): Promise<void> {
  try {
    await (deliveredData(result) ? recordIngestSuccess(client, job) : recordIngestAttempt(client, job));
  } catch (error) {
    logEvent("error", "ingest_status_write_failed", { ingest_job: job, ...describeError(error) });
  }
}

/** The same on its own connection, for when the job's one is closed or it had none. */
export async function recordOnNewConnection(
  env: Env,
  job: string,
  write: (client: PgClient, job: string) => Promise<void>
): Promise<void> {
  try {
    await withDb(env, (client) => write(client, job));
  } catch (error) {
    logEvent("error", "ingest_status_write_failed", { ingest_job: job, ...describeError(error) });
  }
}

/** Called when a job failed. */
export async function recordFailedRun(message: IngestQueueMessage, env: Env): Promise<void> {
  const job = ingestJobKey(message);
  if (job) {
    await recordOnNewConnection(env, job, recordIngestAttempt);
  }
}

/**
 * Runs one job. Any failure throws, so the queue retries the message
 * with backoff and eventually dead-letters it; nothing is silently replaced
 * with placeholder data.
 */
export async function handleIngestJob(message: IngestQueueMessage, env: Env): Promise<SourceRunResult[]> {
  const started = Date.now();
  const results = await runJob(message, env);
  for (const result of results) {
    logEvent("info", "ingest_completed", { job: message.job, run_id: message.run_id, duration_ms: Date.now() - started, ...result });
  }
  return results;
}

async function runJob(message: IngestQueueMessage, env: Env): Promise<SourceRunResult[]> {
  switch (message.job) {
    case "RECOMPUTE_DERIVED":
      // Retired job type; derived series are computed during ingestion.
      return [];
    case "BACKUP_DB": {
      const backup = await runBackup(env);
      logEvent("info", "backup_completed", { run_id: message.run_id, ...backup });
      await recordOnNewConnection(env, BACKUP_JOB, recordIngestSuccess);
      return [];
    }
    case "INGEST_SEC": {
      const cik = typeof message.params.cik === "string" ? message.params.cik : "";
      if (!/^\d{1,10}$/.test(cik)) {
        throw new Error("INGEST_SEC requires params.cik (digits).");
      }
      return [
        await withDb(env, async (client) => {
          const result = await ingestSec({ client, env, runId: message.run_id }, cik);
          await recordStatus(client, ingestJobKey(message)!, result);
          return result;
        })
      ];
    }
    case "INGEST_MACRO": {
      const requested = message.params.source;
      // Legacy messages without `source` run every macro source.
      const sources = typeof requested === "string" ? [requested] : MACRO_SOURCES;
      const results: SourceRunResult[] = [];
      for (const source of sources) {
        const runner = MACRO_RUNNERS[source as MacroSource];
        if (!runner) {
          throw new Error(`Unknown macro source: ${String(source)}`);
        }
        results.push(
          await withDb(env, async (client) => {
            const result = await runner({ client, env, runId: message.run_id });
            await recordStatus(client, `MACRO:${source}`, result);
            return result;
          })
        );
      }
      return results;
    }
  }
}
