# 온비드 OpenAPI 점검별 조회 파라미터

- **기준:** 2026-12-25 12:26 수동 점검(#1319)이 실제로 보낸 요청 40건. 코드의 뜻은 온비드 OpenAPI 활용가이드(명세서)에서 확인했다.
- **대상:** 서비스 26종, 조회 기능(오퍼레이션) 29개. 모두 읽기 전용 GET 요청이다.
- **이 문서의 성격:** 사람이 읽기 위한 정리본이다. 실제 값은 코드와 등록부가 정하므로, 조회조건을 바꾸면 이 문서도 함께 고친다(아래 "값을 정하는 곳").

## 읽는 법

- **공통값:** 모든 요청에 `serviceKey`(비공개), `pageNo=1`, `resultType=json`이 들어간다.
- **건수(`numOfRows`):** 따로 적지 않은 것은 1건이다.
- **굵은 이름**은 명세서의 필수 항목이다.
- "오늘"은 한국 시간(KST) 기준 날짜이고 `YYYYMMDD`로 보낸다. 괄호 안은 2026-12-25에 보낸 값이다.

## 1. 물건 목록

| 서비스 | 오퍼레이션 | 파라미터 값 | 건수 |
|---|---|---|---|
| 001 부동산 목록 | `getRlstCltrList` | **`prptDivCd`**=전체 10종<br>**`pvctTrgtYn`**=N<br>`bidPrdYmdStart`·`bidPrdYmdEnd`=오늘(20261225) | 100 |
| 002 동산 목록 | `getMvastCltrList` | **`prptDivCd`**=전체 10종<br>**`pvctTrgtYn`**=N | 1 |
| 002 동산 목록 (009에 쓸 유가증권 찾기) | `getMvastCltrList` | 위와 같음 + `cltrUsgMclsCtgrId`=11200(유가증권) | 10 |
| 003 차량 목록 | `getCarCltrList` | **`prptDivCd`**=전체 10종<br>**`pvctTrgtYn`**=N | 1 |

## 2. 물건 상세

번호는 앞선 목록의 응답에서 가져오므로 점검할 때마다 달라질 수 있다.

| 서비스 | 오퍼레이션 | 파라미터 (#1319의 값) | 번호를 가져오는 곳 |
|---|---|---|---|
| 004 부동산 상세 | `getRlstDtlInf` | **`cltrMngNo`**(2026-1200-072278 외 9건)<br>`pbctCdtnNo`(6334705 외 9건) | 001의 100줄 중 최대 10건, 날마다 변경 |
| 005 동산 상세 | `getMvastDtlInf` | **`cltrMngNo`**(2026-1100-064139) | 002의 첫 물건 |
| 006 차량 상세 | `getCarDtlInf` | **`cltrMngNo`**(2026-1200-068749) | 003의 첫 물건 |
| 007 입찰정보 | `getCltrBidInf` | **`cltrMngNo`**(2026-1100-064139)<br>**`pbctCdtnNo`**(6328407) | 002의 첫 물건 |
| 009 유가증권 상세 | `getSctDtlInf` | **`cltrMngNo`**(2026-0900-054189는 0건 → 2026-1200-071236은 정상) | 002를 유가증권 조건으로 조회한 목록. 0건이면 다른 물건으로 최대 3건 |

## 3. 입찰결과·공고

| 서비스 | 오퍼레이션 | 파라미터 값 | 건수 |
|---|---|---|---|
| 013 물건 입찰결과 목록 | `getCltrBidRsltList` | **`cltrTypeCd`**=0001(부동산)<br>**`prptDivCd`**=0007(압류재산)<br>**`opbdDtStart`**=7일 전(20261218)<br>**`opbdDtEnd`**=오늘(20261225) | 10 |
| 015 공고 목록 | `getPbancList` | 013과 같음 | 10 |
| 019 공고 입찰결과 목록 | `getPbancBidRsltList` | 013과 같음 | 1 |
| 014 물건 입찰결과 상세 | `getCltrBidRsltDtl` | **`cltrMngNo`**(2026-14712-004): 013의 첫 물건. 0건이면 다른 물건으로 최대 3건 | 1 |
| 016 공고 상세 | `getPbancDtlInf` | **`pbancMngNo`**(202611-40938-00): 015의 10건 중 1건, 날마다 변경 | 1 |
| 017 공고 입찰정보 | `getPbancBidInf` | 016과 같은 공고 | 1 |
| 018 공고 물건정보 | `getPbancCltrInf` | 016과 같은 공고 | 1 |
| 020 공고 입찰결과 상세 | `getPbancBidRsltDtl` | 016과 같은 공고 | 1 |

## 4. 순위·정부재산·코드·통계

| 서비스 | 오퍼레이션 | 파라미터 값 |
|---|---|---|
| 010 관심물건 순위 | `getItrsCltrRnkClg` | **`cltrDivNm`**=부동산 |
| 011 조회수 순위 | `getInqRnkClg` | **`cltrDivNm`**=부동산 |
| 012 저감률 순위 | `get50PctDecrCltr` | **`cltrDivNm`**=부동산 |
| 021 국유일반재산 | `getGvwsGnrPrptInf` | **`sdnm`**=서울특별시 |
| 022 공유일반재산 | `getPbownGnrPrptInf` | **`sdnm`**=강원도 (결과 0건) |
| 023 친일귀속재산 | `getPjpnBlnPrptInf` | **`sdnm`**=서울특별시 |
| 024 불용품 | `getDisuseCmdtyInf` | 없음 |
| 025 용도코드 | `getOnbidUsgCodeInfo` | 없음 |
| 025 상세주소 | `getOnbidDtlAddrInfo` | 없음 |
| 026 지역별 통계 (캠코) | `getKamcoCltrClarStats` | **`statsTypeCd`**=0021(압류재산)<br>**`inqPerd`**=작년(2025) |
| 026 지역별 통계 (이용기관) | `getOrgCltrClarStats` | **`inqPerd`**=작년(2025) |
| 027 용도별 통계 (캠코) | `getKamcoCltrUsgStats` | **`statsTypeCd`**=0041(압류재산)<br>**`inqPerd`**=작년(2025) |
| 027 용도별 통계 (이용기관) | `getOrgCltrUsgStats` | **`inqPerd`**=작년(2025) |

## 코드의 뜻

| 항목 | 값 |
|---|---|
| `prptDivCd` 재산유형 (전체 10종) | 0007 압류, 0010 국유, 0005 기타일반, 0004 불용품, 0002 공유, 0003 금융권담보, 0006 유입, 0008 수탁, 0011 공공개발, 0013 파산 |
| `pvctTrgtYn` 수의계약가능여부 | Y 가능, N 불가능 |
| `cltrTypeCd` 물건유형 | 0001 부동산, 0002 자동차, 0003 동산 |
| `cltrDivNm` 물건구분명 | 부동산, 동산, 자동차 중 하나 |
| `statsTypeCd` 통계 유형 (026) | 0021 압류, 0024 국유, 0025 수탁/유입, 0026 공유 |
| `statsTypeCd` 통계 유형 (027) | 0041 압류, 0044 국유, 0045 수탁/유입, 0046 공유 |
| `inqPerd` 조회기간 | 연도별 YYYY, 월별 YYYYMM, 분기별 YYYY-Q |

## 알아둘 점

1. **조회 범위가 좁은 곳:** 입찰결과·공고(013·015·019)는 부동산·압류재산만, 순위(010~012)는 부동산만, 캠코 통계(026·027)는 압류재산만 본다.
2. **동산·차량은 첫 물건 1건만 본다.** 날마다 대상을 바꾸는 방식은 부동산(001·004)과 공고(015~018·020)에만 적용돼 있다.
3. **022 공유일반재산은 0건이 나온다.** 다른 조건으로도 0건이었던 기록이 있어 "정상(데이터 없음)"으로 판정한다. 자세한 내용은 [api-registry.md](api-registry.md) 참고.
4. **등록부와 명세서의 차이:** 010~012의 `cltrDivNm`은 명세서에 필수로 적혀 있으나 등록부에는 필수 항목으로 들어 있지 않다. 값은 보내고 있어 점검에는 영향이 없다.
5. **008은 없다.** 서비스 번호 001~027 중 008에 해당하는 명세서가 확인되지 않았다.

## 값을 정하는 곳

| 대상 | 위치 |
|---|---|
| 001·004 부동산 목록·상세 | `lib/checks/public-fetcher.ts` |
| 나머지의 고정값·날짜 | `scripts/build-api-registry.py`의 `PROBE_INPUTS` → `data/registry/api-registry.json`의 `probe.input` (json은 손으로 고치지 않음) |
| 목록 → 상세로 번호를 넘기는 관계, 0건일 때 재조회, 날마다 바꾸기 | `lib/checks/cross-api.ts` |
| 날짜 자리표시자(`{TODAY}`·`{DAYS_AGO_7}`·`{PREV_YEAR}`) 풀이 | `lib/checks/generic-probe.ts` |
