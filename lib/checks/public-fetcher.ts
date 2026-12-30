// Design Ref: DESIGN §5.1(2. 조회), PRD 5-2 규칙 4~6, 7-6, SEC-10·11, 부록 A — PUBLIC 조회기 (온비드 부동산 물건목록·물건상세)
// 공공데이터포털 온비드 OpenAPI를 "읽기 전용(GET)"으로만 부른다.
//   public-list   = 부동산 물건목록 getRlstCltrList2   (호출 1번)
//   public-detail = 부동산 물건상세 getRlstDtlInf2     (목록에서 받은 물건마다 호출 1번)
// 안전 장치:
//   - https와 허용된 호스트(apis.data.go.kr)만 부른다. 그 밖의 주소는 호출 전에 거부한다.
//   - 서비스키는 서버 환경변수에서만 받는다. 주소(키 포함)는 로그·오류 문구·기록 어디에도 남기지 않는다.
//   - 요청마다 타임아웃(설정값), 엔진이 알려 준 남은 호출 수·남은 시간을 넘지 않는다.
//   - 서비스키·호출 한도 문제는 일반 실패와 구분하고, 그 순간 더 부르지 않는다.
//   - 저장하는 필드는 부록 A의 허용 목록뿐이다 (응답 전체를 저장하지 않는다).
import { findOperation } from "@/lib/registry";
import { checkResponseSchema, mergeSchemaChecks, type SchemaCheckResult } from "./probe/schema-check";
import { parseOnbidBody } from "./public-response";
import { kstDayNumber, toKstDateString } from "@/lib/time";
import { dailySample, LINK_VALUE_PATTERN, pickCandidates, rotate } from "./cross-api";
import { createPacer } from "./service-limits";
import type { ApiCheckRecord, ApiFetchResult, ApiOutcome, FetchContext, FetchedRecord, Fetcher } from "./types";

export const PUBLIC_ALLOWED_HOSTS: readonly string[] = ["apis.data.go.kr"];
export const PUBLIC_LIST_URL = "https://apis.data.go.kr/B010003/OnbidRlstListSrvc2/getRlstCltrList2";
export const PUBLIC_DETAIL_URL = "https://apis.data.go.kr/B010003/OnbidRlstDtlSrvc2/getRlstDtlInf2";
export const PUBLIC_ENDPOINTS = ["public-list", "public-detail"] as const;
// 점검 이름 → 서비스 등록부(R01)의 오퍼레이션. 점검 상태 판정(승인·스키마)이 이 연결로 등록부 정보를 찾는다
export const PUBLIC_ENDPOINT_OPERATIONS: Record<(typeof PUBLIC_ENDPOINTS)[number], string> = {
  "public-list": "SVC-API-001/getRlstCltrList",
  "public-detail": "SVC-API-004/getRlstDtlInf",
};

// 부록 A: 저장을 허용하는 PUBLIC 필드. DB(collected_items)의 허용 목록과 같아야 한다 (마이그레이션 …_allow_public_fields).
export const PUBLIC_STORED_FIELDS = ["cltrMngNo", "pbctCdtnNo", "onbidCltrNm", "orgNm", "cltrBidBgngDt", "cltrBidEndDt", "pbctStatCd"] as const;

// 재산유형 전체(압류·국유·기타일반·불용품·공유·금융권담보·유입·수탁·공공개발·파산). 쉼표로 여러 개를 한 번에 요청할 수 있다.
const ALL_PROPERTY_TYPES = "0007,0010,0005,0004,0002,0003,0006,0008,0011,0013";
const LIST_ROWS = 100; // 부동산 목록에서 받아 올 줄 수 (호출은 1번)
const LIST_SAMPLE_SIZE = 10; // 그중 상세까지 점검할 물건 수의 상한. 물건 1건마다 상세 호출이 1번 든다

// 등록부의 점검 입력으로 부르는 추가 오퍼레이션 (일반 조회기). 요청은 1건(numOfRows=1)만 받아 호출 비용을 최소화하고, 응답은 저장하지 않고 판정에만 쓴다
export type ExtraOperation = {
  endpoint: string;
  operationKey: string;
  url: string;
  params: Record<string, string>;
  linkFields?: readonly string[]; // 응답에서 식별키 값을 뽑아 둘 항목 (교차 참조의 부모·자식)
  inputNames?: readonly string[]; // 엔진이 다른 오퍼레이션의 응답에서 얻어 넘겨주는 필수 입력 이름 (교차 참조의 자식)
  // 부모 목록을 조건으로 한 번 더 조회해 식별키를 얻는 자식 (유가증권 상세처럼 일부 물건에만 있는 경우). 부모 조회 1번 + 자식 1번 = 기본 호출 2번
  lookup?: { endpoint: string; url: string; params: Record<string, string>; field: string; matchField: string; matchValue: string; candidates?: { rows: number; max: number } };
  linkRows?: number; // 부모 목록에서 받아 올 건수 (없으면 1건). 응답 구조 확인은 건수와 관계없이 첫 건으로만 한다
  linkOffset?: number; // 식별키 목록의 시작 위치를 옮길 칸 수 (날마다 다른 물건을 자식 점검에 쓰려고)
};

export type PublicFetcherOptions = {
  serviceKey: string; // .env의 DATA_GO_KR_SERVICE_KEY (서버 전용)
  timeoutSeconds: number; // 설정값 api_timeout_seconds
  fetchImpl?: typeof fetch; // 시험에서 가짜 응답으로 바꿔 끼운다
  now?: () => number;
  extraOperations?: readonly ExtraOperation[]; // 목록·상세 외에 점검할 오퍼레이션 (generic-probe.ts가 만든다)
  callIntervalMs?: number | null; // 같은 서비스에 연달아 보내는 요청 사이의 최소 간격 (설정값 public_call_interval_ms). 비우면 기다리지 않는다
  sleep?: (ms: number) => Promise<void>; // 시험에서 바꿔 끼운다
};

// 발급받은 키가 이미 URL 인코딩된 형태(% 포함)면 그대로, 아니면 인코딩해서 쓴다. (한 번 더 인코딩하면 인증에 실패한다)
export function encodeServiceKey(raw: string): string {
  return /%[0-9A-Fa-f]{2}/.test(raw) ? raw : encodeURIComponent(raw);
}

// 호출 전에 주소를 검사한다 (SEC-10)
export function assertAllowedUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("허용되지 않은 주소입니다.");
  }
  if (parsed.protocol !== "https:" || !PUBLIC_ALLOWED_HOSTS.includes(parsed.hostname)) throw new Error("허용되지 않은 주소입니다.");
}

// 응답 값은 모두 문자열로 바꿔 담는다 (숫자로 오는 번호·날짜도 같은 모양으로). 없는 값(null·undefined)은 담지 않아 "없음"으로 남는다.
function pickStoredFields(item: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of PUBLIC_STORED_FIELDS) {
    const value = item[key];
    if (value !== null && value !== undefined && typeof value !== "object") out[key] = String(value);
  }
  return out;
}

type CallResult = { check: ApiCheckRecord; items: Record<string, unknown>[] };

export function createPublicFetcher(options: PublicFetcherOptions): Fetcher {
  const { serviceKey, timeoutSeconds, fetchImpl = fetch, now = Date.now, extraOperations = [], callIntervalMs = null, sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) } = options;
  if (!serviceKey) throw new Error("DATA_GO_KR_SERVICE_KEY가 없습니다. .env을 확인해 주세요.");
  if (!(timeoutSeconds > 0)) throw new Error("타임아웃(초)은 0보다 커야 합니다.");
  const encodedKey = encodeServiceKey(serviceKey);
  const pacer = createPacer(callIntervalMs, now, sleep);

  const extraByName = new Map(extraOperations.map((e) => [e.endpoint, e]));
  // 점검 이름이 가리키는 등록부 오퍼레이션 키 ("서비스ID/오퍼레이션ID")
  const operationKeyOf = (name: string): string | undefined => PUBLIC_ENDPOINT_OPERATIONS[name as (typeof PUBLIC_ENDPOINTS)[number]] ?? extraByName.get(name)?.operationKey;

  // 목록에서 받은 물건들: 상세 조회의 입력
  let listed: { cltrMngNo: string; pbctCdtnNo: string }[] = [];

  // API 1번 호출. 어떤 일이 있어도 예외를 던지지 않고 결과(outcome)로 돌려준다. 키가 든 주소는 밖으로 나가지 않는다.
  async function call(endpointName: string, baseUrl: string, params: Record<string, string>, schemaItems = Infinity): Promise<CallResult> {
    const url = `${baseUrl}?serviceKey=${encodedKey}&${new URLSearchParams(params).toString()}`;
    assertAllowedUrl(url);
    const [apiId, operationId] = (operationKeyOf(endpointName) ?? "/").split("/");
    await pacer.wait(apiId); // 같은 서비스로 가는 직전 요청과 최소 간격을 둔다 (응답 시간 측정에는 넣지 않는다)
    const started = now();
    // 기록용 요청 요약: 서비스키를 뺀 조회 조건만 (PRD 5-2-2 7단계, SEC-10)
    const requestSummary = new URLSearchParams(params).toString();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutSeconds * 1000);
    const done = (
      outcome: ApiOutcome,
      httpStatus: number | null,
      recordCount: number | null,
      items: Record<string, unknown>[] = [],
      resultCode: string | null = null,
      schema: SchemaCheckResult | null = null,
    ): CallResult => ({
      check: { endpointName, httpStatus, durationMs: Math.max(0, now() - started), outcome, recordCount, dataValid: outcome === "success" ? true : null, resultCode, schema, apiId: apiId || null, operationId: operationId || null, requestSummary },
      items,
    });
    try {
      const response = await fetchImpl(url, { method: "GET", signal: controller.signal, headers: { Accept: "application/json" } });
      if (response.status === 401 || response.status === 403 || response.status === 429) return done("auth_or_quota", response.status, null);
      if (!response.ok) return done("http_error", response.status, null);
      const parsed = parseOnbidBody(await response.text());
      if (parsed.kind === "ok") {
        // 필수 응답 항목 확인은 저장용으로 줄이기 전의 원본 항목에서 한다 (등록부의 응답 항목 기준)
        const fields = findOperation(operationKeyOf(endpointName) ?? "")?.operation.responseFields ?? [];
        return done("success", response.status, parsed.items.length, parsed.items, "00", checkResponseSchema(parsed.items.slice(0, schemaItems), fields));
      }
      if (parsed.kind === "nodata") return done("empty_result", response.status, 0, [], parsed.code);
      if (parsed.kind === "auth_or_quota") return done("auth_or_quota", response.status, null, [], parsed.code);
      return done("http_error", response.status, null, [], parsed.code);
    } catch (error) {
      // 오류 객체에는 주소(키 포함)가 들어 있을 수 있어 문구를 옮기지 않는다
      return done(error instanceof Error && error.name === "AbortError" ? "timeout" : "http_error", null, null);
    } finally {
      clearTimeout(timer);
    }
  }

  // 시간 초과(timeout)면 같은 요청을 한 번만 더 보낸다. 키·한도 문제나 HTTP 오류는 다시 보내지 않는다(한도를 더 쓰지 않으려고).
  // 첫 시도의 시간 초과도 api_checks에 그대로 남기려고 두 시도를 모두 attempts로 돌려준다. 재시도 쪽 줄에는 retries=1을 붙인다
  async function callRetrying(endpointName: string, baseUrl: string, params: Record<string, string>, schemaItems: number, canRetry: () => boolean): Promise<CallResult & { attempts: ApiCheckRecord[] }> {
    const first = await call(endpointName, baseUrl, params, schemaItems);
    if (first.check.outcome !== "timeout" || !canRetry()) return { ...first, attempts: [first.check] };
    const second = await call(endpointName, baseUrl, params, schemaItems);
    second.check.retries = 1;
    return { ...second, attempts: [first.check, second.check] };
  }
  // 재시도가 한 번 더 걸려도 남은 시간 안에 끝나는가 (요청 하나는 최대 타임아웃만큼 걸린다)
  const timeFits = (startedMs: number, context: FetchContext) => now() - startedMs + timeoutSeconds * 1000 <= context.remainingMs;

  async function fetchList(context: FetchContext): Promise<ApiFetchResult> {
    const startedList = now();
    // 조건이 없으면 입찰일이 2999년인 대기 물건만 맨 앞에 나와(2026-12-25 확인) 입찰기간에 오늘(KST)이 들어가는 물건만 조회한다
    const today = toKstDateString(new Date(now())).replaceAll("-", "");
    const { check, items, attempts } = await callRetrying("public-list", PUBLIC_LIST_URL, {
      pageNo: "1",
      numOfRows: String(LIST_ROWS),
      resultType: "json",
      prptDivCd: ALL_PROPERTY_TYPES,
      pvctTrgtYn: "N",
      bidPrdYmdStart: today,
      bidPrdYmdEnd: today,
    }, Infinity, () => context.remainingCalls >= 2 && timeFits(startedList, context));
    // 남은 호출 중 목록에 쓴 만큼(재시도 포함)을 빼고, 나머지 안에서 상세까지 볼 물건 수를 정한다
    const sampleSize = Math.min(LIST_SAMPLE_SIZE, Math.max(1, context.remainingCalls - attempts.length));
    const collectedAtMs = now();
    const seen = new Set<string>();
    const distinct: FetchedRecord[] = [];
    items.forEach((item, index) => {
      const fields = pickStoredFields(item);
      const itemKey = fields.cltrMngNo?.trim() ? fields.cltrMngNo : `NO-ID-${index + 1}`; // 식별값이 없어도 버리지 않고 필수정보 이상징후로 잡히게 한다
      if (seen.has(itemKey)) return; // 같은 물건이 중복 응답이면 첫 줄만 쓴다 (한 점검에서 같은 물건의 같은 종류는 한 줄)
      seen.add(itemKey);
      distinct.push({ itemKey, fields, collectedAtMs });
    });
    const records = dailySample(distinct, sampleSize, kstDayNumber(new Date(collectedAtMs))); // 목록 앞쪽에는 장기 입찰 물건이 늘 있어 날마다 다른 물건을 고른다
    listed = records.flatMap((r) => {
      const { cltrMngNo, pbctCdtnNo } = r.fields;
      return typeof cltrMngNo === "string" && cltrMngNo && typeof pbctCdtnNo === "string" && pbctCdtnNo ? [{ cltrMngNo, pbctCdtnNo }] : [];
    });
    return { ...check, recordCount: check.outcome === "success" ? records.length : check.recordCount, records, httpCalls: attempts.length, ...(attempts.length > 1 ? { subChecks: attempts } : {}) };
  }

  async function fetchDetails(context: FetchContext): Promise<ApiFetchResult> {
    const startedAll = now();
    const subChecks: ApiCheckRecord[] = []; // 호출 1번마다 1줄 (시간 초과 뒤 재시도한 첫 시도도 포함)
    const finals: ApiCheckRecord[] = []; // 물건마다 마지막 시도의 결과 (요약 판정에 쓴다)
    const records: FetchedRecord[] = [];
    const requeried = { tried: 0, recovered: 0 };
    for (const target of listed) {
      if (subChecks.length >= context.remainingCalls) break; // 호출 상한
      if (now() - startedAll >= context.remainingMs) break; // 실행시간 제한
      const detailParams = { pageNo: "1", numOfRows: "1", resultType: "json", cltrMngNo: target.cltrMngNo, pbctCdtnNo: target.pbctCdtnNo };
      const canRetry = () => subChecks.length + 1 < context.remainingCalls && timeFits(startedAll, context);
      const firstTry = await callRetrying("public-detail", PUBLIC_DETAIL_URL, detailParams, Infinity, canRetry);
      let { check, items } = firstTry;
      subChecks.push(...firstTry.attempts);
      // 상세가 0건이면 일시적인 응답 누락인지 구분하려고 호출 여유가 있을 때 한 번 더 조회한다. 그래도 0건이면 판정을 보류(UNVERIFIED)로 남긴다 (DQ_LIST_DETAIL_REF)
      if (check.outcome === "empty_result" && subChecks.length < context.remainingCalls && now() - startedAll < context.remainingMs) {
        finals.push(check); // 다시 조회하기 전의 0건도 남겨 둔다 (아래 요약에서 전부 0건인지 볼 때 쓴다)
        requeried.tried += 1;
        ({ check, items } = await call("public-detail", PUBLIC_DETAIL_URL, detailParams));
        subChecks.push(check);
        if (check.outcome === "success" && items[0]) requeried.recovered += 1;
      }
      finals.push(check);
      if (check.outcome === "success" && items[0]) {
        const fields = pickStoredFields(items[0]);
        records.push({ itemKey: target.cltrMngNo, fields, collectedAtMs: now() });
      }
      if (check.outcome === "auth_or_quota") break; // 키·한도 문제가 나면 더 부르지 않는다
    }

    // 하나의 조회 결과로 요약: 키·한도 문제 > 성공 > 전부 빈 결과 > 시간 초과 > 그 밖의 실패
    const has = (outcome: ApiOutcome) => finals.some((c) => c.outcome === outcome);
    const outcome: ApiOutcome = has("auth_or_quota")
      ? "auth_or_quota"
      : records.length > 0
        ? "success"
        : finals.length === 0 || finals.every((c) => c.outcome === "empty_result")
          ? "empty_result"
          : has("timeout")
            ? "timeout"
            : "http_error";
    // 요약의 결과코드: 서비스키·한도 문제가 있었다면 그 코드, 아니면 가장 마지막 호출의 코드
    const decisive = finals.find((c) => c.outcome === "auth_or_quota") ?? finals.at(-1);
    const retries = subChecks.reduce((n, c) => n + (c.retries ?? 0), 0);
    return {
      endpointName: "public-detail",
      resultCode: decisive?.resultCode ?? null,
      schema: mergeSchemaChecks(subChecks.map((c) => c.schema)),
      requestSummary: `물건관리번호·공매조건번호로 ${subChecks.length}건 조회`,
      ...(retries > 0 ? { retries } : {}),
      httpStatus: finals.at(-1)?.httpStatus ?? null,
      durationMs: Math.max(0, now() - startedAll),
      outcome,
      recordCount: outcome === "success" ? records.length : outcome === "empty_result" ? 0 : null,
      dataValid: outcome === "success" ? true : null,
      records,
      httpCalls: subChecks.length,
      subChecks,
      requeried,
    };
  }

  // 추가 오퍼레이션 1개: 호출 1번(0건이면 여유 안에서 다른 물건으로 더 부를 수 있다). 조회 결과는 저장하지 않는다(records 비움)
  async function fetchExtra(extra: ExtraOperation, context: FetchContext): Promise<ApiFetchResult> {
    const startedAll = now();
    // 다른 오퍼레이션의 응답에서 얻은 입력값은 선언된 이름만 받고, 요청 주소에 넣어도 안전한 모양일 때만 쓴다
    const given: Record<string, string> = {};
    for (const name of extra.inputNames ?? []) {
      const value = context.inputs?.[name];
      if (value === undefined || !LINK_VALUE_PATTERN.test(value)) throw new Error(`'${extra.endpoint}'에 필요한 입력값(${name})이 없습니다.`);
      given[name] = value;
    }
    // 부모 목록 조회: 조건(params)으로 부른 응답에서 matchField가 matchValue인 물건의 식별키를 얻는다. 얻지 못하면 자식을 부르지 않는다(검증 불가, 장애로 단정하지 않음). 이미 보낸 부모 호출은 예외로 버리지 않고 돌려줘 호출 수·기록·한도 판단에 들어가게 한다
    let lookupChecks: ApiCheckRecord[] = [];
    // 시간 초과 재시도는 "뒤에 남은 점검의 몫을 뺀 여유 호출 수(spareCalls)" 안에서, 남은 시간이 충분할 때만 한다
    let retriesUsed = 0;
    const canRetry = () => retriesUsed < (context.spareCalls ?? 0) && timeFits(startedAll, context);
    const retryGate = () => {
      const ok = canRetry();
      if (ok) retriesUsed += 1;
      return ok;
    };
    let alternatives = (context.alternatives ?? []).filter((inputs) => (extra.inputNames ?? []).every((name) => LINK_VALUE_PATTERN.test(inputs[name] ?? "")));
    const lookup = extra.lookup;
    if (lookup) {
      const found = await callRetrying(lookup.endpoint, lookup.url, { pageNo: "1", numOfRows: String(lookup.candidates?.rows ?? 1), resultType: "json", ...lookup.params }, Infinity, retryGate);
      lookupChecks = found.attempts;
      const matched = found.check.outcome === "success" ? found.items.filter((item) => String(item[lookup.matchField]) === lookup.matchValue).map((item) => String(item[lookup.field] ?? "")) : [];
      const [first, ...others] = pickCandidates(matched, lookup.candidates?.max ?? 1);
      if (first === undefined) return { ...found.check, endpointName: extra.endpoint, records: [], httpCalls: found.attempts.length, subChecks: found.attempts, inputMissing: true };
      given[lookup.field] = first;
      alternatives = others.map((value) => ({ [lookup.field]: value }));
    }
    const attemptsMade: ApiCheckRecord[] = []; // 본 호출의 모든 시도 (재시도의 첫 시도 포함)
    const callWith = async () => {
      const r = await callRetrying(extra.endpoint, extra.url, { pageNo: "1", numOfRows: String(extra.linkRows ?? 1), resultType: "json", ...extra.params, ...given }, extra.linkRows === undefined ? Infinity : 1, retryGate);
      attemptsMade.push(...r.attempts);
      return r;
    };
    let { check, items } = await callWith();
    const tried = [check]; // 물건마다 마지막 시도의 결과
    // 0건이면 그 물건에만 상세가 없는 것일 수 있어 다른 물건으로 불러 본다. 0건이 아닌 결과(정상·실패·한도)가 나오면 그 결과를 그대로 쓰고 멈춘다 (실패를 감추지 않는다)
    for (const inputs of alternatives) {
      if (check.outcome !== "empty_result" || tried.length + retriesUsed > (context.spareCalls ?? 0) || now() - startedAll >= context.remainingMs) break;
      Object.assign(given, inputs);
      ({ check, items } = await callWith());
      tried.push(check);
    }
    const subChecks = [...lookupChecks, ...attemptsMade]; // 호출 1번마다 api_checks 한 줄 (부모 조회는 부모 오퍼레이션 이름으로 남는다)
    const result: ApiFetchResult = { ...check, recordCount: check.outcome === "success" ? items.length : check.recordCount, records: [], httpCalls: subChecks.length };
    if (subChecks.length > 1) result.subChecks = subChecks;
    if (tried.length > 1) result.triedItems = tried.length;
    if (extra.inputNames) result.usedInputs = { ...given };
    if (lookup) {
      result.lookupParentValues = { [lookup.field]: [given[lookup.field]] };
    }
    if (extra.linkFields && check.outcome === "success") {
      result.linkValues = Object.fromEntries(
        extra.linkFields.map((field) => [field, rotate(items.slice(0, extra.linkRows ?? 5), extra.linkOffset ?? 0).map((item) => item[field]).filter((v): v is string | number => typeof v === "string" || typeof v === "number").map(String)]),
      );
    }
    return result;
  }

  return (endpoint, context) => {
    const extra = extraByName.get(endpoint);
    if (extra) return fetchExtra(extra, context);
    if (endpoint === "public-list") return fetchList(context);
    if (endpoint === "public-detail") return fetchDetails(context);
    throw new Error(`알 수 없는 PUBLIC 조회 이름입니다: ${endpoint}`);
  };
}
