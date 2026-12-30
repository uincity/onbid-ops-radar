// 시간 초과 재시도 시험 (엔진까지) — 시간 초과가 나면 같은 요청을 한 번 더 보내고, 정상이면 "주의(재시도 후 정상)"로 남기는지 본다.
// 실제 온비드 API는 부르지 않는다. 가짜 응답(fetchImpl)과 메모리 저장소만 쓴다.
import { describe, expect, it } from "vitest";
import { genericProbeTargets } from "@/lib/checks/generic-probe";
import { createPublicFetcher } from "@/lib/checks/public-fetcher";
import { runCheck } from "@/lib/checks/run-check";
import type { ApiCheckRecord, CheckStore, ProbeRecord, RecordAction } from "@/lib/checks/types";
import { API_REGISTRY } from "@/lib/registry";
import { DEFAULT_SETTING_VALUES, parseSettings } from "@/lib/settings/schema";

const settings = parseSettings(Object.entries(DEFAULT_SETTING_VALUES).map(([key, value]) => ({ key, value })));
const NOW = new Date("2026-11-03T03:00:00Z");
const KEY = "abc%2Fdef%3D%3D";
const timeoutErr = () => Object.assign(new Error("aborted"), { name: "AbortError" });

const okBody = (items: unknown) => new Response(JSON.stringify({ header: { resultCode: "00", resultMsg: "NORMAL_CODE" }, body: { items: { item: items }, totalCount: 1 } }));
// 등록부의 필수 응답 항목을 모두 채운 가짜 응답: 응답 구조 확인(스키마)을 통과시켜, 재시도 판정만 따로 볼 수 있게 한다
const OPERATIONS = API_REGISTRY.services.flatMap((s) => s.operations);
const bodyFor = (pathName: string, over: Record<string, unknown> = {}) => {
  const op = OPERATIONS.find((o) => o.url.endsWith(`/${pathName}`));
  const item: Record<string, unknown> = {};
  for (const f of op?.responseFields ?? []) if (f.required) item[f.name] = f.type.startsWith("NUMBER") ? 1 : "2026-1100-000001";
  return okBody({ ...item, ...over });
};

function memoryStore() {
  const rec = { apiChecks: [] as ApiCheckRecord[], probes: [] as ProbeRecord[], logs: [] as { level: string; code: string; message: string }[] };
  const store: CheckStore = {
    async startRun() {
      return { runId: 31, status: "running" };
    },
    async recordApiCheck(_id, r) {
      rec.apiChecks.push(r);
    },
    async recordProbe(_id, _s, p) {
      rec.probes.push(p);
    },
    async recentProbeHistory() {
      return [];
    },
    async countPublicCallsToday() {
      return 0;
    },
    async countPublicCallsTodayByService() {
      return {};
    },
    async saveCollected() {},
    async recordDetection() {
      return { anomalyId: 1, action: "created" as RecordAction };
    },
    async log(_id, level, code, message) {
      rec.logs.push({ level, code, message });
    },
    async finishRun() {},
  };
  return { store, rec };
}

// timeoutsOf(경로 끝, 앞에서부터 몇 번 시간 초과를 낼지): 그 주소의 호출만 센다
function run(timeouts: Record<string, number>) {
  const seen: Record<string, number> = {};
  const urls: URL[] = [];
  const impl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    urls.push(url);
    const name = url.pathname.split("/").pop()!;
    // 유가증권 조건의 동산 목록(009 준비 호출)은 따로 센다
    const key = name === "getMvastCltrList2" && url.searchParams.get("cltrUsgMclsCtgrId") === "11200" ? `${name}#sct` : name;
    seen[key] = (seen[key] ?? 0) + 1;
    if (seen[key] <= (timeouts[key] ?? 0)) throw timeoutErr();
    return bodyFor(name);
  }) as typeof fetch;
  const targets = genericProbeTargets(NOW);
  const fetcher = createPublicFetcher({ serviceKey: KEY, timeoutSeconds: 10, fetchImpl: impl, extraOperations: targets });
  const endpoints = targets.map((t) => ({ endpoint: t.endpoint, operationKey: t.operationKey }));
  const mem = memoryStore();
  return runCheck({ trigger: "manual", source: "PUBLIC", settings, store: mem.store, fetcher, extraEndpoints: endpoints }).then((result) => ({ result, rec: mem.rec, urls }));
}

const probeOf = (r: Awaited<ReturnType<typeof run>>, prefix: string) => r.result.probes.find((p) => p.operationKey.startsWith(prefix))!;

describe("시간 초과 재시도 (엔진)", () => {
  it("동산 목록(002)이 한 번 시간 초과 뒤 정상이면 주의(RETRIED_THEN_OK)이고, 실패로 세지 않는다", async () => {
    const r = await run({ getMvastCltrList2: 1 });
    expect(probeOf(r, "SVC-API-002/").result).toMatchObject({ status: "DEGRADED", reason: "RETRIED_THEN_OK", attempted: true });
    // 두 시도 모두 api_checks에 남는다: 시간 초과 1줄 + 정상 1줄
    const calls = r.rec.apiChecks.filter((c) => c.endpointName.includes("svc-api-002"));
    expect(calls.slice(0, 2).map((c) => c.outcome)).toEqual(["timeout", "success"]); // 3번째는 유가증권 상세(009)의 부모 조회
    expect(r.rec.logs.filter((l) => l.code === "TIMEOUT_RETRY")).toHaveLength(1);
    expect(r.result.probes.some((p) => p.operationKey.startsWith("SVC-API-002/") && p.result.status === "FAIL")).toBe(false);
  });

  it("두 번 다 시간 초과면 실패(TIMEOUT)이고 더 보내지 않는다 (한 칸 밖)", async () => {
    const r = await run({ getMvastCltrList2: 2 });
    expect(probeOf(r, "SVC-API-002/").result).toMatchObject({ status: "FAIL", code: "TIMEOUT" });
    expect(r.urls.filter((u) => u.pathname.endsWith("getMvastCltrList2") && u.searchParams.get("cltrUsgMclsCtgrId") !== "11200")).toHaveLength(2);
  });

  it("목록(001)이 한 번 시간 초과 뒤 정상이면 주의이고, 상세 점검도 이어서 정상으로 돈다", async () => {
    const r = await run({ getRlstCltrList2: 1 });
    expect(probeOf(r, "SVC-API-001/").result).toMatchObject({ status: "DEGRADED", reason: "RETRIED_THEN_OK" });
    expect(probeOf(r, "SVC-API-004/").result.status).toMatch(/PASS|DEGRADED/);
  });

  it("시간 초과가 없으면 재시도 기록도 없다 (기존 동작 그대로)", async () => {
    const r = await run({});
    expect(r.rec.logs.filter((l) => l.code === "TIMEOUT_RETRY")).toHaveLength(0);
    expect(r.rec.apiChecks.some((c) => (c.retries ?? 0) > 0)).toBe(false);
  });
});
