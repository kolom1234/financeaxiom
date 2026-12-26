import { queryIngestHealth } from "../services/ingestStatus";
import { okJson } from "./utils";
import type { Env } from "../types";

/**
 * Freshness of every ingest job. Public, so it names jobs and times only; error
 * details stay in the logs. Stale jobs still answer 200: the API itself works,
 * and callers read `data.status`. A database failure answers 503 like any route.
 */
export async function handleHealth(request: Request, env: Env): Promise<Response> {
  return okJson(request, env, await queryIngestHealth(env));
}
