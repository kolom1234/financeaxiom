import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { unstable_startWorker } from "wrangler";
import { CRON } from "../../src/ingest/schedule";
import { resetTestDb } from "../helpers/pgDb";
import { servePglite } from "../helpers/pgServer";

// The other suites replace `pg` and run in Node. This one runs the bundled Worker in the Workers
// runtime with the real driver, so an update of pg, wrangler or the runtime cannot break it unseen.
let worker: Awaited<ReturnType<typeof unstable_startWorker>>;
let server: Awaited<ReturnType<typeof servePglite>>;

beforeAll(async () => {
  server = await servePglite(await resetTestDb({ sampleData: true }));
  vi.stubEnv("CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE", `postgresql://postgres:postgres@127.0.0.1:${server.port}/postgres`);
  vi.stubEnv("WRANGLER_SEND_METRICS", "false");
  worker = await unstable_startWorker({
    config: fileURLToPath(new URL("../../wrangler.toml", import.meta.url)),
    envFiles: [],
    dev: { remote: false, watch: false, persist: false, inspector: false, logLevel: "error", server: { hostname: "127.0.0.1", port: 0 } }
  });
  await worker.ready;
}, 120_000);

afterAll(async () => {
  await worker?.dispose();
  await server?.close();
  vi.unstubAllEnvs();
});

async function data(path: string): Promise<any> {
  const response = await worker.fetch(`http://localhost${path}`);
  const body = (await response.json()) as any;
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body.data;
}

it("answers from the database", async () => {
  expect((await data("/api/health")).jobs).toHaveLength(17);
  expect((await data("/api/feed?tab=latest")).items.length).toBeGreaterThan(0);
  const [observation] = (await data("/api/series/EU_HICP_RAW?mode=raw")).observations;
  expect(observation.obs_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});

it("runs a job from the cron to the queue, the database and R2", async () => {
  const started = await worker.fetch(`http://localhost/cdn-cgi/handler/scheduled?cron=${encodeURIComponent(CRON.backup)}`);
  expect(await started.text()).toBe("ok");
  // Through the API, not testDb(): a query from here would run inside the job's transaction.
  await vi.waitFor(async () => expect((await data("/api/health")).jobs).toContainEqual(expect.objectContaining({ job: "BACKUP", state: "ok" })), {
    timeout: 30_000,
    interval: 500
  });
}, 40_000);
