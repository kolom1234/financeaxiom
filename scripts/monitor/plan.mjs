/**
 * Decides which alert issues to open and close. Pure: no network, no clock.
 * One issue per problem key; the key is kept in a hidden marker in the issue body.
 */

/** More stale SEC issuers than this means SEC collection as a whole is down: one issue, not one per company. */
const SEC_GROUP_ABOVE = 3;

export const marker = (key) => `<!-- health-watch:${key} -->`;

export function keyOf(issue) {
  return /<!-- health-watch:(\S+) -->/.exec(issue.body ?? "")?.[1] ?? null;
}

function formatTime(iso) {
  if (!iso) {
    return "기록 없음";
  }
  const time = new Date(iso).toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }).slice(0, 16);
  return `${time} (한국 시간)`;
}

const nameOf = (job) => (job.job === "BACKUP" ? "DB 백업" : job.name);
const jobLine = (job) => `- ${nameOf(job)}: 마지막 성공 ${formatTime(job.last_success_at)}`;

function jobProblem(job) {
  if (job.job === "WATCH") {
    return {
      key: job.job,
      title: "[장애] 장애 점검이 제때 시작되지 않고 있습니다",
      detail: [
        `- Worker가 점검을 마지막으로 시작한 때: ${formatTime(job.last_success_at)}`,
        "- 그동안은 GitHub 예약으로만 점검하므로 다른 장애를 몇 시간 늦게 알 수 있습니다.",
        "- 오류가 `HTTP 401`이면 GitHub 토큰이 만료된 것입니다. 새 토큰을 Worker 비밀값 `GITHUB_WATCH_TOKEN`에 넣으면 됩니다."
      ].join("\n")
    };
  }
  const hours = job.max_age_minutes / 60;
  const label = job.job.startsWith("SEC:") ? `SEC 공시 (${job.name}) 수집이` : job.job === "BACKUP" ? "DB 백업이" : `${job.name} 수집이`;
  return {
    key: job.job,
    title: `[장애] ${label} ${hours}시간 넘게 성공하지 못했습니다`,
    detail: jobLine(job)
  };
}

/**
 * @param checks { site: {ok, detail}, api: {ok, detail, jobs} }
 * @param openIssues issues this watcher opened earlier: [{number, body}]
 * @returns { open: [{key, title, detail}], close: [{number, key}] }
 */
export function planAlerts(checks, openIssues) {
  const problems = [];
  const unhealthy = new Set();
  const add = (problem) => {
    problems.push(problem);
    unhealthy.add(problem.key);
  };

  if (!checks.site.ok) {
    add({ key: "SITE", title: "[장애] 홈페이지가 응답하지 않습니다", detail: checks.site.detail });
  }
  if (!checks.api.ok) {
    add({ key: "API", title: "[장애] API가 응답하지 않습니다", detail: checks.api.detail });
  } else {
    const stale = checks.api.jobs.filter((job) => job.state === "stale");
    const staleSec = stale.filter((job) => job.job.startsWith("SEC:"));
    const grouped = staleSec.length > SEC_GROUP_ABOVE;
    if (grouped) {
      add({
        key: "SEC",
        title: `[장애] SEC 공시 수집이 멈췄습니다 (${staleSec.length}개사)`,
        detail: staleSec.map(jobLine).join("\n")
      });
    }
    for (const job of stale) {
      // Every stale job keeps its own open issue open, even while the group issue covers it.
      unhealthy.add(job.job);
      if (!(grouped && staleSec.includes(job))) {
        problems.push(jobProblem(job));
      }
    }
  }

  const open = new Map(openIssues.map((issue) => [keyOf(issue), issue]).filter(([key]) => key));
  // Without an API answer the state of the ingest jobs is unknown: leave their issues alone.
  const known = (key) => key === "SITE" || key === "API" || checks.api.ok;
  return {
    open: problems.filter((problem) => !open.has(problem.key)),
    close: [...open].filter(([key]) => known(key) && !unhealthy.has(key)).map(([key, issue]) => ({ number: issue.number, key }))
  };
}
