// Cron 작업 목록·SQL·출력 가림 시험 (W08) — 순수 함수만, DB에 접속하지 않는다
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { CRON_JOBS, buildRegisterStatements, buildRemoveStatements, jobsToRemove, maskText, selectedJobs } from "../../scripts/lib/cron-jobs.mjs";

const SECRET = "s3cret-VALUE-1234";
const URL = "https://my-app.example.vercel.app";

describe("작업 목록", () => {
  it("이름이 겹치지 않고 웹 작업은 매시 :07 점검, 매분 재확인 확인, 10분 자체 감시, 하루 1회 보존 삭제다", () => {
    const names = CRON_JOBS.map((j) => j.name);
    expect(new Set(names).size).toBe(names.length);
    const web = CRON_JOBS.filter((j) => j.group === "web");
    expect(web.map((j) => [j.name, j.schedule, j.path ?? j.sql])).toEqual([
      ["onbid-web-check", "7 * * * *", "/api/cron/web-check"],
      ["onbid-web-retry", "* * * * *", "select public.web_enqueue_due_retries()"],
      ["onbid-web-heartbeat", "*/10 * * * *", "select public.web_monitor_heartbeat()"],
      ["onbid-web-retention", "30 18 * * *", "select public.web_retention_cleanup()"],
    ]);
  });

  it("OpenAPI 작업: 매일 UTC 23:00 점검(KST 08:00), 평일 UTC 02·05·08시 추가 점검(KST 11·14·17시), 23:30 누락 감지", () => {
    const old = CRON_JOBS.filter((j) => j.group === "openapi");
    expect(old.map((j) => [j.name, j.schedule])).toEqual([["onbid-daily-check", "0 23 * * *"], ["onbid-weekday-check", "0 2,5,8 * * 1-5"], ["onbid-schedule-missed", "30 23 * * *"]]);
  });
});

describe("핵심 시간대 촉진 점검 작업(W26)", () => {
  it("5분마다 :02부터 도는 SQL 작업이고, --web-critical을 붙여야만 등록된다", () => {
    const job = CRON_JOBS.find((j) => j.name === "onbid-web-critical");
    expect(job).toMatchObject({ group: "web-critical", kind: "sql", schedule: "2-57/5 * * * *", sql: "select public.web_critical_tick()" });
    expect(selectedJobs({ includeWeb: true }).some((j) => j.name === "onbid-web-critical"), "--web만으로는 등록되지 않는다").toBe(false);
    expect(selectedJobs({ includeWeb: false, includeCritical: true }).map((j) => j.name)).toEqual(["onbid-daily-check", "onbid-weekday-check", "onbid-schedule-missed", "onbid-web-critical"]);
    const sql = buildRegisterStatements({ includeWeb: false, includeCritical: true, cronSecret: SECRET, appUrl: URL }).filter((s) => s.includes("cron.schedule"));
    expect(sql.some((s) => s.includes("onbid-web-critical") && s.includes("web_critical_tick"))).toBe(true);
  });

  it("5분 간격 :02 시작은 :07 기준 5·10·15·20·30분 간격의 모든 칸을 포함한다 (:07 제외 칸 포함)", () => {
    const ticks = new Set<number>();
    for (let m = 2; m <= 57; m += 5) ticks.add(m);
    for (const interval of [5, 10, 15, 20, 30]) for (let m = 7 + interval; m < 67; m += interval) expect(ticks.has(m % 60), `간격 ${interval}분의 칸 :${m % 60}`).toBe(true);
  });
});

describe("등록 범위", () => {
  const statements = (includeWeb: boolean) => buildRegisterStatements({ includeWeb, cronSecret: SECRET, appUrl: URL }).filter((s) => s.includes("cron.schedule"));

  it("--web이 없으면 OpenAPI 작업 3개만 등록하고 웹 작업은 만들지 않는다", () => {
    const s = statements(false);
    expect(s).toHaveLength(3);
    expect(s.join("\n")).not.toContain("web-check");
  });

  it("--web이면 웹 작업이 더해지고 Vault에서 주소·비밀값을 읽는다(SQL에 값이 직접 들어가지 않는다)", () => {
    const s = statements(true);
    expect(s).toHaveLength(7);
    const web = s.find((x) => x.includes("onbid-web-check"))!;
    expect(web).toContain("'7 * * * *'");
    expect(web).toContain("'/api/cron/web-check'");
    expect(web).toContain("vault.decrypted_secrets");
    expect(web).not.toContain(SECRET);
    expect(web).not.toContain(URL);
  });

  it("작업 선택 함수도 같은 범위를 돌려준다", () => {
    expect(selectedJobs({ includeWeb: false }).map((j) => j.group)).toEqual(["openapi", "openapi", "openapi"]);
    expect(selectedJobs({ includeWeb: true })).toHaveLength(7);
  });
});

describe("해제 범위", () => {
  it("--remove(all)는 기존+웹 전부, --remove-web(web)은 웹 작업 이름만 해제한다", () => {
    const all = buildRemoveStatements({ scope: "all" })[0];
    expect(all).toContain("onbid-daily-check");
    expect(all).toContain("onbid-weekday-check");
    expect(all).toContain("onbid-schedule-missed");
    expect(all).toContain("onbid-web-check");
    expect(all).toContain("onbid-web-retry");
    expect(all).toContain("onbid-web-heartbeat");
    expect(all).toContain("onbid-web-retention");
    const web = buildRemoveStatements({ scope: "web" })[0];
    expect(web).toContain("onbid-web-check");
    expect(web).toContain("onbid-web-retry");
    expect(web).toContain("onbid-web-heartbeat");
    expect(web).toContain("onbid-web-retention");
    expect(web).not.toContain("onbid-daily-check");
    expect(web).not.toContain("onbid-weekday-check");
    expect(web).not.toContain("onbid-schedule-missed");
    expect(web).toContain("onbid-web-critical"); // 촉진 점검 작업도 웹 작업과 함께 해제된다
    expect(all).toContain("onbid-web-critical");
    expect(jobsToRemove({ scope: "web" }).map((j) => j.group)).toEqual(["web", "web", "web", "web", "web-critical"]);
  });
});

describe("출력 가림", () => {
  it("모든 비밀값과 앱 주소를 가린다 (여러 번 나와도, 하나가 다른 값의 일부여도)", () => {
    const text = `a ${SECRET} b ${SECRET} c ${URL}/x tg=123:ABC chat=-100999 short=ABC`;
    const out = maskText(text, { secrets: [SECRET, "123:ABC", "-100999"], appUrl: URL });
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain(URL);
    expect(out).not.toContain("123:ABC");
    expect(out).not.toContain("-100999");
    expect(out).toContain("(앱 주소)/x");
    // 긴 값을 먼저 가려, 짧은 값이 긴 값의 일부여도 조각이 남지 않는다
    expect(maskText("token=123:ABC", { secrets: ["ABC", "123:ABC"] })).toBe("token=****");
  });

  it("값이 없거나 빈 문자열이면 건너뛴다(빈 값이 모든 글자를 가리지 않는다)", () => {
    expect(maskText("hello", { secrets: [undefined, "", null], appUrl: "" })).toBe("hello");
  });

  it("실제 스크립트의 미리 보기(--web, --dry)에도 비밀값·주소가 나타나지 않고 DB는 바뀌지 않는다", () => {
    const env = { ...process.env, SUPABASE_PROJECT_REF: "dummyref", SUPABASE_ACCESS_TOKEN: "dummy-token", CRON_SECRET: SECRET, TELEGRAM_BOT_TOKEN: "999:TGTOKEN" };
    const run = spawnSync(process.execPath, ["scripts/setup-cron.mjs", "--app-url", URL, "--web"], { env, encoding: "utf8" });
    expect(run.status).toBe(0);
    const out = run.stdout + run.stderr;
    expect(out).toContain("미리 보기입니다");
    expect(out).toContain("onbid-web-check");
    for (const secret of [SECRET, URL, "999:TGTOKEN"]) expect(out).not.toContain(secret);
  });

  it("해제 미리 보기에서 --remove와 --web을 함께 쓰면 거부한다", () => {
    const env = { ...process.env, SUPABASE_PROJECT_REF: "dummyref", SUPABASE_ACCESS_TOKEN: "dummy-token", CRON_SECRET: SECRET };
    const run = spawnSync(process.execPath, ["scripts/setup-cron.mjs", "--remove", "--web"], { env, encoding: "utf8" });
    expect(run.status).toBe(1);
  });
});
