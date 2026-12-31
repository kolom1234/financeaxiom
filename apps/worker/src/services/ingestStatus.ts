import { TRACKED_COMPANIES } from "../ingest/trackedCompanies";
import { MACRO_SOURCES } from "../ingest/types";
import type { SourceRunResult } from "../ingest/sources/types";
import type { Env, IngestQueueMessage } from "../types";
import { withDb, type PgClient } from "./db";

/**
 * How long a job may go without a success before it counts as stale. Single
 * failures are normal (SEC 429, BEA 503) and covered by the next run or a
 * retry: SEC and the start of the health watch run every 10 minutes, macro
 * sources every 3 hours, the database backup once a day.
 */
export const MAX_AGE_MINUTES = { SEC: 2 * 60, MACRO: 12 * 60, BACKUP: 36 * 60, WATCH: 60 } as const;

export const BACKUP_JOB = "BACKUP";
export const WATCH_JOB = "WATCH";

export type JobState = "ok" | "stale" | "pending";

export interface JobHealth {
  job: string;
  name: string;
  state: JobState;
  last_success_at: string | null;
  max_age_minutes: number;
}

export interface IngestHealth {
  status: "ok" | "stale";
  checked_at: string;
  jobs: JobHealth[];
}

function normalizeCik(cik: string): string {
  return cik.padStart(10, "0");
}

function secJob(cik: string): string {
  const normalized = normalizeCik(cik);
  return `SEC:${TRACKED_COMPANIES.find((company) => company.cik === normalized)?.slug ?? normalized}`;
}

/** Status key of a queue message; null for a message that covers no single job. */
export function ingestJobKey(message: IngestQueueMessage): string | null {
  if (message.job === "BACKUP_DB") {
    return BACKUP_JOB;
  }
  const { cik, source } = message.params;
  if (message.job === "INGEST_SEC") {
    return typeof cik === "string" ? secJob(cik) : null;
  }
  return message.job === "INGEST_MACRO" && typeof source === "string" ? `MACRO:${source}` : null;
}

/** A run counts as a success only if the source delivered data, not for an empty answer or a skipped run. */
export function deliveredData(result: SourceRunResult): boolean {
  return result.status === "ok" && (result.observations ?? 0) + (result.filings ?? 0) > 0;
}

export async function recordIngestSuccess(client: PgClient, job: string): Promise<void> {
  await client.query(
    `insert into ingest_status (job, last_success_at) values ($1, now())
     on conflict (job) do update set last_success_at = excluded.last_success_at`,
    [job]
  );
}

/** Registers a job that ran without success, so that one that never succeeds becomes stale too. */
export async function recordIngestAttempt(client: PgClient, job: string): Promise<void> {
  await client.query("insert into ingest_status (job) values ($1) on conflict (job) do nothing", [job]);
}

interface StatusRow {
  job: string;
  last_success_at: Date | string | null;
  created_at: Date | string;
}

/** Health of every job the schedule runs. A job without a row has not run since it was added ("pending"). */
export function evaluateIngestHealth(rows: StatusRow[], now: Date): IngestHealth {
  const byJob = new Map(rows.map((row) => [row.job, row]));
  const expected = [
    ...TRACKED_COMPANIES.filter((company) => company.secFilings).map((company) => ({
      job: `SEC:${company.slug}`,
      name: company.entity,
      maxAge: MAX_AGE_MINUTES.SEC
    })),
    ...MACRO_SOURCES.map((source) => ({ job: `MACRO:${source}`, name: source as string, maxAge: MAX_AGE_MINUTES.MACRO })),
    { job: BACKUP_JOB, name: "Database backup", maxAge: MAX_AGE_MINUTES.BACKUP },
    { job: WATCH_JOB, name: "Start of the health watch", maxAge: MAX_AGE_MINUTES.WATCH }
  ];

  const jobs = expected.map(({ job, name, maxAge }): JobHealth => {
    const row = byJob.get(job);
    const reference = row ? new Date(row.last_success_at ?? row.created_at) : null;
    const state = !reference ? "pending" : now.getTime() - reference.getTime() > maxAge * 60_000 ? "stale" : "ok";
    return {
      job,
      name,
      state,
      last_success_at: row?.last_success_at ? new Date(row.last_success_at).toISOString() : null,
      max_age_minutes: maxAge
    };
  });
  return { status: jobs.some((job) => job.state === "stale") ? "stale" : "ok", checked_at: now.toISOString(), jobs };
}

export async function queryIngestHealth(env: Env): Promise<IngestHealth> {
  return withDb(env, async (client) => {
    const result = await client.query("select job, last_success_at, created_at from ingest_status");
    return evaluateIngestHealth(result.rows as StatusRow[], new Date());
  });
}
