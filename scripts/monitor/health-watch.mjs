/**
 * Outside check of the site, the API and the ingest jobs, run by
 * .github/workflows/health-watch.yml. Opens a GitHub issue when something is
 * down or stale and closes it on recovery; GitHub e-mails the repository owner
 * for both. Without GITHUB_TOKEN it only prints what it would do:
 *
 *   node scripts/monitor/health-watch.mjs
 */
import { marker, planAlerts } from "./plan.mjs";

const SITE_URL = process.env.WATCH_SITE_URL ?? "https://financeaxiom.com/";
const HEALTH_URL = process.env.WATCH_HEALTH_URL ?? "https://api.financeaxiom.com/api/health";
const ATTEMPTS = 3;
const RETRY_MS = Number(process.env.WATCH_RETRY_MS ?? 20_000);
const TIMEOUT_MS = 15_000;

const { GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_REPOSITORY_OWNER, GITHUB_RUN_ID, GITHUB_SERVER_URL } = process.env;

/** Runs `read` on the response until it accepts it; three failures in a row are a problem. */
async function check(url, read) {
  let detail = "";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { "user-agent": "health-watch" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (response.ok) {
        return { ok: true, ...read(await response.text()) };
      }
      detail = `HTTP ${response.status}`;
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error);
    }
    if (attempt < ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
  return { ok: false, detail: `- ${url}: ${ATTEMPTS}번 연속 실패 (${detail})` };
}

function readSite(html) {
  if (!html.includes('<div id="root">')) {
    throw new Error("unexpected page content");
  }
  return {};
}

function readHealth(text) {
  const jobs = JSON.parse(text)?.data?.jobs;
  if (!Array.isArray(jobs) || jobs.length === 0) {
    throw new Error("unexpected health response");
  }
  return { jobs };
}

async function github(method, path, body) {
  const response = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${GITHUB_TOKEN}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28"
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (!response.ok) {
    throw new Error(`GitHub ${method} ${path}: HTTP ${response.status} ${(await response.text()).slice(0, 200)}`);
  }
  return response.status === 204 ? null : response.json();
}

function issueBody(problem) {
  const event = problem.key === "WATCH" ? "health_watch_start_failed" : "queue_job_failed";
  return [
    problem.detail,
    "",
    "원인은 Cloudflare 대시보드의 Worker 로그에서 `${event}`를 찾아보면 나옵니다. 복구되면 이 이슈는 자동으로 닫힙니다.",
    "",
    `확인한 실행: ${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`,
    marker(problem.key)
  ].join("\n");
}

const [site, api] = await Promise.all([check(SITE_URL, readSite), check(HEALTH_URL, readHealth)]);
console.log(`site: ${site.ok ? "ok" : site.detail}`);
console.log(`api: ${api.ok ? "ok" : api.detail}`);
for (const job of api.jobs ?? []) {
  console.log(`  ${job.state.padEnd(7)} ${job.job.padEnd(16)} last success ${job.last_success_at ?? "-"}`);
}

// Only issues this workflow opened: anyone can open an issue with a marker in a public repository.
const openIssues = GITHUB_TOKEN
  ? (await github("GET", "/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100")).filter((issue) => !issue.pull_request)
  : [];
const plan = planAlerts({ site, api }, openIssues);

for (const problem of plan.open) {
  console.log(`open: ${problem.title}\n${problem.detail}`);
  if (GITHUB_TOKEN) {
    await github("POST", "/issues", { title: problem.title, body: issueBody(problem), assignees: [GITHUB_REPOSITORY_OWNER] });
  }
}
for (const { number, key } of plan.close) {
  console.log(`close: #${number} (${key} recovered)`);
  await github("PATCH", `/issues/${number}`, { state: "closed", state_reason: "completed" });
}
if (plan.open.length === 0 && plan.close.length === 0) {
  console.log("no change");
}
