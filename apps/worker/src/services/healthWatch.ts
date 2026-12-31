import { fetchUpstream } from "../ingest/http";
import { recordOnNewConnection } from "../ingest/queue";
import type { Env } from "../types";
import { WATCH_JOB, recordIngestAttempt, recordIngestSuccess } from "./ingestStatus";
import { describeError, logEvent } from "./log";

const DISPATCH_URL = "https://api.github.com/repos/kolom1234/financeaxiom/actions/workflows/health-watch.yml/dispatches";

/**
 * Starts the outside check of this service (.github/workflows/health-watch.yml): GitHub runs its own
 * schedule hours late. Never throws. Repeated failures, such as an expired token, make the WATCH job
 * stale, which the runs that GitHub still starts by itself report.
 */
export async function startHealthWatch(env: Env): Promise<void> {
  try {
    const token = env.GITHUB_WATCH_TOKEN?.trim();
    if (!token) {
      throw new Error("GITHUB_WATCH_TOKEN is not configured");
    }
    await fetchUpstream(
      DISPATCH_URL,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/vnd.github+json",
          "content-type": "application/json",
          "x-github-api-version": "2022-11-28",
          // GitHub refuses requests without a name, and a Worker sends none by default.
          "user-agent": "financeaxiom-worker"
        },
        body: JSON.stringify({ ref: "main" })
      },
      "github"
    );
    await recordOnNewConnection(env, WATCH_JOB, recordIngestSuccess);
  } catch (error) {
    logEvent("error", "health_watch_start_failed", describeError(error));
    await recordOnNewConnection(env, WATCH_JOB, recordIngestAttempt);
  }
}
