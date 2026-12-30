import { describe, expect, it } from "vitest";
import worker from "../../src/index";
import { CRON, buildScheduledMessages } from "../../src/ingest/schedule";
import { TRACKED_COMPANIES } from "../../src/ingest/trackedCompanies";
import { createMockEnv } from "../helpers/mockEnv";
import type { Env, IngestQueueMessage } from "../../src/types";
import { readFileSync } from "node:fs";

class MockQueue<T> {
  readonly messages: T[] = [];
  async sendBatch(batch: Array<{ body: T }>): Promise<void> {
    this.messages.push(...batch.map((entry) => entry.body));
  }
}

function controller(cron: string): any {
  return { cron, scheduledTime: Date.now(), noRetry: () => undefined };
}

describe("scheduled cron dispatch", () => {
  it("enqueues one SEC job per tracked issuer on the 10-minute cron", async () => {
    const ingest = new MockQueue<IngestQueueMessage>();
    const env = createMockEnv({ INGEST_QUEUE: ingest as unknown as Env["INGEST_QUEUE"] });
    await worker.scheduled(controller(CRON.sec), env);
    expect(ingest.messages.every((message) => message.job === "INGEST_SEC")).toBe(true);
    expect(ingest.messages.map((message) => message.params.cik)).toEqual(TRACKED_COMPANIES.map((company) => company.cik));
    expect(ingest.messages).toHaveLength(10);
  });

  it("enqueues one message per macro source on the 3-hour cron (no retired RECOMPUTE_DERIVED)", async () => {
    const { ingest } = buildScheduledMessages(CRON.macro, "run");
    // Conditional-license sources (Eurostat, OECD, World Bank) are no longer fetched.
    expect(ingest.map((message) => message.params.source)).toEqual(["BLS", "EIA", "ECB", "FRB", "BEA"]);
    expect(ingest.every((message) => message.job === "INGEST_MACRO")).toBe(true);
  });

  it("enqueues one database backup on the daily cron", () => {
    expect(buildScheduledMessages(CRON.backup, "run").ingest).toEqual([{ job: "BACKUP_DB", run_id: "run", params: {} }]);
  });

  it("schedules no GDELT or retention jobs (removed)", () => {
    for (const cron of ["*/5 * * * *", "17 4 * * *"]) {
      expect(buildScheduledMessages(cron, "run").ingest).toEqual([]);
    }
    expect(buildScheduledMessages(undefined, "run").ingest.map((message) => message.job)).not.toContain("INGEST_GDELT");
  });

  it("uses exactly the cron expressions declared in wrangler.toml", () => {
    const toml = readFileSync(new URL("../../wrangler.toml", import.meta.url), "utf8");
    const declared = /crons\s*=\s*\[([^\]]*)\]/.exec(toml)?.[1]?.match(/"([^"]+)"/g)?.map((value) => value.slice(1, -1)) ?? [];
    expect([...declared].sort()).toEqual(Object.values(CRON).sort());
  });
});
