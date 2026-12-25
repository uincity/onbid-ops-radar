// Cron 작업 목록·SQL 만들기·출력 가림 (R07 + 홈페이지 모니터링 W08)
// scripts/setup-cron.mjs가 쓰고, 단위 시험(tests/unit/cron-jobs.test.ts)이 가림·해제 범위를 확인한다. DB·네트워크에 접속하지 않는 순수 함수만 둔다.
import { EXTRA_RUN_KST_HOURS, SCHEDULED_RUN_UTC } from "./schedule-clock.mjs";

export const SECRET_NAME = "onbid_cron_secret";
export const URL_NAME = "onbid_app_url";

const { hour, minute } = SCHEDULED_RUN_UTC;
const missedMinute = (minute + 30) % 60; // 예정 + 30분 (설정값 기본 대기시간과 같다)
const missedHour = hour + Math.floor((minute + 30) / 60);

// 작업 목록은 모두 여기 상수 배열에서 관리한다.
//   group "openapi": 기존 OpenAPI 예약 점검 (기본으로 등록)   group "web": 홈페이지 모니터링 (--web을 붙여야 등록)
//   group "web-critical": 핵심 시간대 촉진 점검(W26) (--web-critical을 붙여야 등록. 설정 web_critical_enabled=false이면 DB 함수가 아무것도 하지 않는다)
//   kind "post": pg_net으로 앱 경로에 POST   kind "sql": DB 함수를 직접 호출
export const CRON_JOBS = [
  { name: "onbid-daily-check", group: "openapi", kind: "post", schedule: `${minute} ${hour} * * *`, path: "/api/cron/daily-check", label: "예약 점검 호출: 매일 KST 08:00" },
  // 08:00과 같은 입구를 평일에 더 부른다. 연속 실패 기준(3회)이 이틀이 아니라 당일에 채워지게 한다
  { name: "onbid-weekday-check", group: "openapi", kind: "post", schedule: `0 ${EXTRA_RUN_KST_HOURS.map((h) => h - 9).join(",")} * * 1-5`, path: "/api/cron/daily-check", label: `평일 추가 점검 호출: 월~금 KST ${EXTRA_RUN_KST_HOURS.map((h) => `${h}:00`).join("·")}` },
  { name: "onbid-schedule-missed", group: "openapi", kind: "sql", schedule: `${missedMinute} ${missedHour} * * *`, sql: "select public.mark_schedule_missed()", label: "누락 감지: 매일 KST 08:30" },
  // 매시 :07 (UTC와 KST의 분이 같다). 정시 칸은 앱이 호출 시각에서 계산한다
  { name: "onbid-web-check", group: "web", kind: "post", schedule: "7 * * * *", path: "/api/cron/web-check", label: "홈페이지 정시 점검: 매시 :07" },
  // 매분 실행하지만 DB 함수가 "예정 시각이 지난 재확인·대체 실행 줄이 있을 때만" 앱(/api/cron/web-retry)을 부른다. 빈 큐에서는 앱 호출이 없다
  { name: "onbid-web-retry", group: "web", kind: "sql", schedule: "* * * * *", sql: "select public.web_enqueue_due_retries()", label: "홈페이지 재확인 확인: 매분(예정된 줄이 있을 때만 앱 호출)" },
  // 앱과 독립인 자체 감시(W16): 10분마다 DB 함수가 정시 점검이 멈췄는지 보고, 멈췄으면 pg_net으로 텔레그램을 직접 부른다
  { name: "onbid-web-heartbeat", group: "web", kind: "sql", schedule: "*/10 * * * *", sql: "select public.web_monitor_heartbeat()", label: "홈페이지 점검 자체 감시: 10분마다(정지 알림은 앱 없이 직접 발송)" },
  // 하루 1회 보존 삭제(W19): KST 03:30 = UTC 18:30. 90일이 지난 날을 요약해 저장한 뒤 점검 기록을 삭제하고 cron 실행 기록(14일 초과)도 정리한다
  { name: "onbid-web-retention", group: "web", kind: "sql", schedule: "30 18 * * *", sql: "select public.web_retention_cleanup()", label: "홈페이지 점검 기록 보존 삭제: 매일 KST 03:30" },
  // 핵심 시간대 촉진 점검(W26): 5분마다(:02, :07, :12 …) DB 함수가 "켜져 있고 평일 핵심 시간대의 촉진 칸"일 때만 앱(/api/cron/web-check-critical)을 부른다.
  // 칸은 매시 :07 기준 간격(기본 10분 → :17·:27·:37·:47·:57)이라 :02에서 시작하는 5분 간격이면 설정 가능한 모든 간격(5·10·15·20·30)의 칸에 맞는다
  { name: "onbid-web-critical", group: "web-critical", kind: "sql", schedule: "2-57/5 * * * *", sql: "select public.web_critical_tick()", label: "홈페이지 핵심 시간대 촉진 점검 확인: 5분마다(켜져 있고 촉진 칸일 때만 앱 호출)" },
];

const lit = (value) => `'${String(value).replaceAll("'", "''")}'`; // SQL 문자열 값

const postSql = (path) => `select net.http_post(
  url := (select decrypted_secret from vault.decrypted_secrets where name = ${lit(URL_NAME)}) || ${lit(path)},
  headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = ${lit(SECRET_NAME)})),
  body := '{}'::jsonb,
  timeout_milliseconds := 90000
)`;

// 선택한 범위의 작업: 웹을 포함하지 않으면 기존 작업만(기존 동작 불변)
export const selectedJobs = ({ includeWeb, includeCritical = false }) =>
  CRON_JOBS.filter((job) => job.group === "openapi" || (job.group === "web" && includeWeb) || (job.group === "web-critical" && includeCritical));

// 해제 범위: all = 모든 작업(기존+웹), web = 웹 작업만
export const jobsToRemove = ({ scope }) => CRON_JOBS.filter((job) => scope === "all" || job.group === "web" || job.group === "web-critical");

export function buildRemoveStatements({ scope }) {
  const names = jobsToRemove({ scope }).map((job) => lit(job.name)).join(", ");
  return [`select cron.unschedule(jobname) from cron.job where jobname in (${names})`];
}

export function buildRegisterStatements({ includeWeb, includeCritical = false, cronSecret, appUrl }) {
  return [
    `create extension if not exists pg_cron with schema pg_catalog`,
    `create extension if not exists pg_net with schema extensions`,
    // Vault 비밀값: 없으면 만들고, 있으면(방금 만든 것 포함) 값을 맞춘다. create_secret은 uuid, update_secret은 void를 돌려줘 한 case 문으로 합치면 타입 오류가 나므로 두 문장으로 나눈다
    `select vault.create_secret(${lit(cronSecret)}, ${lit(SECRET_NAME)}) where not exists (select 1 from vault.secrets where name = ${lit(SECRET_NAME)})`,
    `select vault.update_secret(id, ${lit(cronSecret)}) from vault.secrets where name = ${lit(SECRET_NAME)}`,
    `select vault.create_secret(${lit(appUrl)}, ${lit(URL_NAME)}) where not exists (select 1 from vault.secrets where name = ${lit(URL_NAME)})`,
    `select vault.update_secret(id, ${lit(appUrl)}) from vault.secrets where name = ${lit(URL_NAME)}`,
    ...selectedJobs({ includeWeb, includeCritical }).map((job) =>
      job.kind === "post" ? `select cron.schedule(${lit(job.name)}, ${lit(job.schedule)}, $job$${postSql(job.path)}$job$)` : `select cron.schedule(${lit(job.name)}, ${lit(job.schedule)}, ${lit(job.sql)})`,
    ),
  ];
}

// 화면 출력용: 알려진 모든 비밀값과 앱 주소를 가린다. 값이 비었거나 undefined인 것은 건너뛴다(빈 문자열로 바꾸면 전부 가려지므로)
// 긴 값부터 가려서, 어떤 비밀값이 다른 비밀값의 일부여도 남지 않게 한다
/**
 * @param {string} text
 * @param {{ secrets?: (string | null | undefined)[], appUrl?: string }} [options]
 */
export function maskText(text, { secrets = [], appUrl } = {}) {
  let out = String(text);
  const list = secrets.filter((s) => typeof s === "string" && s.length > 0).sort((a, b) => b.length - a.length);
  for (const secret of list) out = out.replaceAll(secret, "****");
  if (typeof appUrl === "string" && appUrl.length > 0) out = out.replaceAll(appUrl, "(앱 주소)");
  return out;
}
