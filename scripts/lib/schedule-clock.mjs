// 예약 점검 시각의 UTC 표현 (Supabase Cron은 UTC로 동작한다). 스크립트(.mjs)는 TypeScript인 lib/time.ts를 불러올 수 없어 값을 여기에 둔다.
// KST 08:00 = UTC 23:00 (전날). lib/time.ts의 SCHEDULED_RUN_UTC와 같은 값인지 tests/unit/schedule-clock-drift.test.ts가 확인한다.
export const SCHEDULED_RUN_UTC = { hour: 23, minute: 0 };

// 평일 추가 점검 시각(KST, 정각): 08:00 기본 점검에 더해 장애를 당일에 알아차리려는 점검 (2026-12-25 사용자 승인). 누락 감지는 08:00 기본 점검만 본다.
// UTC로 바꿔도 날짜(요일)가 바뀌지 않도록 09시 이후 시각만 쓴다
export const EXTRA_RUN_KST_HOURS = [11, 14, 17];
