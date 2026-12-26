import type { PgClient } from "../../services/db";
import type { Env } from "../../types";

export interface IngestContext {
  client: PgClient;
  env: Env;
  runId: string;
}

export interface SourceRunResult {
  source: string;
  /** ok: data persisted; skipped: not configured (e.g. missing API key); held: compliance hold. */
  status: "ok" | "skipped" | "held";
  series?: number;
  observations?: number;
  revisions?: number;
  /** Filings read from the source, whether new or already stored. */
  filings?: number;
  /** Feed items written (SEC: newly inserted ones only). */
  items?: number;
  note?: string;
}
