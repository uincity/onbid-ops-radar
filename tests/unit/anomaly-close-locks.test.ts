// 저장된 판정과 반대되는 닫기 버튼 잠금 — 규칙(closeLocks)과 실제 화면(ActionPanel)의 버튼 상태를 함께 확인한다
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ActionPanel } from "@/components/anomalies/actions/action-panel";
import { availableActions, closeLocks } from "@/lib/anomalies/action-input";
import { VERDICTS } from "@/lib/anomalies/labels";

vi.mock("@/app/(app)/anomalies/[id]/actions", () => ({ anomalyAction: async () => ({ status: "idle" }) })); // 서버 액션은 부르지 않는다
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) })); // 시험에는 Next.js 라우터가 없다

const EXPECTED = {
  undetermined: { resolved: false, dismissed: false },
  confirmed_issue: { resolved: false, dismissed: true },
  false_positive: { resolved: true, dismissed: false },
} as const;

const panel = (verdict: string, status = "investigating") =>
  renderToStaticMarkup(
    createElement(ActionPanel, {
      anomaly: { id: 1, verdict, version: 3, assigneeId: "u1" },
      currentUserId: "u1",
      assignees: [],
      available: availableActions({ status, assigneeId: "u1" }, { id: "u1", role: "admin" }),
    }),
  );
const textareaDisabled = (html: string, id: string) => / disabled=""/.test(html.match(new RegExp(`<textarea[^>]*id="${id}"[^>]*>`))![0]);

describe("반대되는 닫기 잠금", () => {
  it.each(VERDICTS.map((v) => [v] as const))("저장된 판정 %s", (verdict) => {
    const want = EXPECTED[verdict];
    const locks = closeLocks(verdict);
    expect({ resolved: !!locks.resolved, dismissed: !!locks.dismissed }).toEqual(want);
    const html = panel(verdict);
    expect(textareaDisabled(html, "note-resolved")).toBe(want.resolved);
    expect(textareaDisabled(html, "note-dismissed")).toBe(want.dismissed);
    expect(html.includes('data-testid="lock-resolved"')).toBe(want.resolved);
    expect(html.includes('data-testid="lock-dismissed"')).toBe(want.dismissed);
  });
  it("이유에 지금 판정과 바꿔야 할 판정을 적는다", () => {
    expect(closeLocks("false_positive").resolved).toMatch(/'정상\(오탐\)'이라 잠겨.*'실제 이상 확인'으로 바꿔/);
    expect(closeLocks("confirmed_issue").dismissed).toMatch(/'실제 이상 확인'이라 잠겨.*'정상\(오탐\)'으로 바꿔/);
  });
  it("종결된 건의 재개 칸은 판정과 관계없이 잠기지 않는다", () => {
    for (const v of ["confirmed_issue", "false_positive"]) expect(textareaDisabled(panel(v, v === "confirmed_issue" ? "resolved" : "dismissed"), "note-reopen")).toBe(false);
  });
});
