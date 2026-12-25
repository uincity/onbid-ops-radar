// 자료형 경고 상세(typeIssues) — 어느 항목이 명세와 어떻게 달랐는지 모양만 기록하고 값 원문은 남기지 않는다
import { describe, expect, it } from "vitest";
import { checkResponseSchema, describeShape, mergeSchemaChecks } from "@/lib/checks/probe/schema-check";
import { detectSchemaIssue } from "@/lib/rules/dq-rules";
import { buildSchemaEvidence } from "@/lib/checks/dq-evidence";

const fields = [
  { name: "pbctNo", type: "NUMBER(22)", required: true },
  { name: "onbidCltrNm", type: "VARCHAR(1000)", required: false },
  { name: "bidList", type: "Array", required: false },
];

describe("describeShape", () => {
  it("값 원문 없이 모양만 돌려준다", () => {
    expect(describeShape("홍길동")).toBe("string(길이 3)");
    expect(describeShape([1, 2])).toBe("array(길이 2)");
    expect(describeShape({ a: 1 })).toBe("object");
    expect(describeShape(true)).toBe("boolean");
  });
});

describe("checkResponseSchema typeIssues", () => {
  it("문제 없으면 비어 있다 (한 칸 안)", () => {
    const r = checkResponseSchema([{ pbctNo: "123", onbidCltrNm: "물건", bidList: [] }], fields);
    expect(r.warnings).toBe(0);
    expect(r.typeIssues).toEqual([]);
  });
  it("숫자 항목에 숫자 아닌 문자가 오면 항목·명세·모양을 남기고 원문은 남기지 않는다 (한 칸 밖)", () => {
    const r = checkResponseSchema([{ pbctNo: "abc-비밀", onbidCltrNm: "물건" }], fields);
    expect(r.warnings).toBe(1);
    expect(r.typeIssues).toEqual([{ field: "pbctNo", expected: "NUMBER(22)", actual: "string(길이 6)", count: 1 }]);
    expect(JSON.stringify(r.typeIssues)).not.toContain("비밀");
  });
  it("같은 항목·같은 모양은 건수로 묶는다", () => {
    const r = checkResponseSchema([{ pbctNo: "x" }, { pbctNo: "y" }], fields);
    expect(r.typeIssues).toEqual([{ field: "pbctNo", expected: "NUMBER(22)", actual: "string(길이 1)", count: 2 }]);
  });
  it("문자 항목에 객체가 오고 배열 항목에 문자가 오는 경우", () => {
    const r = checkResponseSchema([{ onbidCltrNm: { a: 1 }, bidList: "x" }], fields);
    expect(r.typeIssues?.map((t) => `${t.field}:${t.actual}`).sort()).toEqual(["bidList:string(길이 1)", "onbidCltrNm:object"]);
  });
  it("여러 호출 결과를 합칠 때 상세도 합쳐진다", () => {
    const a = checkResponseSchema([{ pbctNo: "x" }], fields);
    const b = checkResponseSchema([{ pbctNo: "y" }], fields);
    expect(mergeSchemaChecks([a, b])?.typeIssues).toEqual([{ field: "pbctNo", expected: "NUMBER(22)", actual: "string(길이 1)", count: 2 }]);
  });
});

describe("이상징후 근거", () => {
  const hashOf = (...items: Record<string, unknown>[]) => buildSchemaEvidence("SVC-API-007", "getCltrBidInf", detectSchemaIssue(checkResponseSchema(items, fields))!).valueHash;

  it("근거에 상세가 들어가고, 상세가 없는 예전 근거와는 지문이 다르다", () => {
    const withDetail = detectSchemaIssue(checkResponseSchema([{ pbctNo: "x" }], fields))!;
    const ev = buildSchemaEvidence("SVC-API-007", "getCltrBidInf", withDetail);
    expect(ev.evidence).toMatchObject({ typeWarnings: 1, typeIssues: [{ field: "pbctNo" }] });
    const noDetail = { ...withDetail, typeIssues: [] };
    expect(buildSchemaEvidence("SVC-API-007", "getCltrBidInf", noDetail).valueHash).not.toBe(ev.valueHash);
  });
  it("상세가 없는 근거의 지문은 예전 방식 그대로다 (#4694에 저장된 값)", () => {
    const old = { missing: [], typeWarnings: 1, inspected: 1 };
    expect(buildSchemaEvidence("SVC-API-007", "getCltrBidInf", old).valueHash).toMatch(/^54e4e856c6de4a77/);
  });
  it("같은 항목이 같은 종류로 어긋나면 길이·건수·순서가 달라도 같은 지문", () => {
    expect(hashOf({ pbctNo: "abc" })).toBe(hashOf({ pbctNo: "x" }));
    expect(hashOf({ pbctNo: "abc" }, { pbctNo: "x" })).toBe(hashOf({ pbctNo: "x" }));
    expect(hashOf({ pbctNo: "x" }, { pbctNo: "1", bidList: "y" })).toBe(hashOf({ pbctNo: "1", bidList: "y" }, { pbctNo: "x" }));
  });
  it("다른 항목이 어긋나거나, 같은 항목이 다른 종류로 어긋나거나, 항목이 하나 더 늘면 다른 지문", () => {
    const base = hashOf({ pbctNo: "x" });
    expect(hashOf({ pbctNo: "1", bidList: "x" })).not.toBe(base);
    expect(hashOf({ pbctNo: { a: 1 } })).not.toBe(base);
    expect(hashOf({ pbctNo: "x", bidList: "x" })).not.toBe(base);
  });
  it("한 항목이 길이만 다른 값으로 상세 20개를 채워도 다른 항목은 빠지지 않는다", () => {
    const crowd = Array.from({ length: 20 }, (_, i) => ({ pbctNo: "x".repeat(i + 1) }));
    expect(checkResponseSchema(crowd, fields).typeIssues).toHaveLength(20);
    const crowded = [...crowd.slice(0, 19), { pbctNo: "x".repeat(20), bidList: "y" }];
    expect(hashOf(...crowded)).toBe(hashOf({ pbctNo: "x", bidList: "y" }));
    const merged = mergeSchemaChecks([checkResponseSchema(crowd, fields), checkResponseSchema([{ pbctNo: "x".repeat(21) }, { bidList: "y" }], fields)])!;
    expect(merged.typeIssues).toHaveLength(21); // 길이만 다른 21번째는 버리고, 처음 보는 bidList는 담는다
    expect(merged.typeIssues!.some((t) => t.field === "bidList")).toBe(true);
  });
});
