# ADR-M7-I: M7-1·M7-2 B안 구현 중 바뀐 점

- 상태: 기록(구현 완료, 사용자 검토 전)
- 날짜: 2026-12-17
- 대상 설계: M7-1 BOM 업로드·버전 승인 B안, M7-2 MRP 소요량·사급재고 차감 B안
- 원칙: 사용자 요청("질문 그만하고 다음 작업 진행")에 따라 세부 사항은 기본값으로 정하고 여기에 적었습니다. 각 항목은 뒤집을 수 있습니다.

## 1. 설계를 그대로 따른 결정

- 계산은 DB 없는 순수 함수, 저장은 포트로만. 모듈 경계는 dependency-cruiser로 강제(FF-06·FF-20).
- 소요량 f(q)와 분할 소모량 = f(누적k) − f(누적k−1). 분할 합은 언제나 f(최종 누적)(FF-11).
- 단위: 손실률 곱한 뒤 EA·매·SET은 올림, 나머지는 소수 셋째 자리 반올림. 그다음 환산 계수 곱하고 셋째 자리 반올림.
- 전기는 WT 사급이면서 재고관리 대상인 줄만. 투영 재고가 음수면 NEGATIVE_PROJECTED 예외를 열고, 막지는 않음.
- ECOUNT는 파일로만 연결(FF-10·FF-19). API 호출 코드 없음.
- 기본값 A30: R13 라인 No. 검사를 넓혀 하이픈(3-1)과 더하기(2+3)를 허용.

## 2. 구현하면서 바뀐 점

| 번호 | 바뀐 점 | 이유 | 되돌리려면 |
|---|---|---|---|
| I-1 | BOM 단위 `매`와 재고 단위 `EA`(또는 반대)는 같은 단위로 보고 환산 없이 통과 | v2의 라벨·스티커는 `매`, ECOUNT 재고 단위는 `EA`인 경우가 있고 1매 = 1EA | `item-master`의 `COUNT_CLASS`에서 빼기 |
| I-2 | ECOUNT 품목에 재고 단위가 비어 있으면 BOM 단위와 같다고 봄(환산 SAME) | 재고 단위가 없는 품목은 비교할 단위가 없음. 막으면 재고 단위 미입력 품목마다 확정이 멈춤 | `resolveConversion`에서 MISSING으로 |
| I-3 | R08(BOM 단위 ≠ 재고 단위이고 확인된 환산 없음)은 업로드에서 경고, MRP 확정에서 거부 | 설계 표는 오류, ECOUNT 절은 경고로 서로 달랐음. BOM 승인은 막지 않고 소요량 확정 때 막음(FF-17) | `validate.ts`의 severity |
| I-4 | 승인 결정에 `CANCELLED`(승인 대기 취소), `BLOCKED_SELF`(작성자 본인 승인 시도 기록)를 더함 | 취소와 본인 승인 시도도 월 검토에서 보이게(FF-08) | `Decision` enum |
| I-5 | F05(품목 마스터 확인 필요)를 줄마다 경고 1건으로 | 설계 기준값(초안 양식 64건)과 맞추기 위해. 처음엔 1건으로 묶었다가 골든 테스트가 잡음 | — |
| I-6 | ECOUNT 차감 엑셀 열 `일자, 창고코드, 품목코드, 수량, 적요`는 임시 | 실제 재고조정 업로드 양식을 아직 못 받음. 적요에 `SCM:배치ID:행번호`를 넣어 되짚을 수 있게 함 | `ECOUNT_EXPORT_HEADER`만 바꾸면 됨 |
| I-7 | 월 재고 회신이 없으면 다음 달 5일(KST)이 지난 뒤부터 경고 | 설계에 날짜가 없어 기본값을 정함 | `dailyAlerts` |
| I-8 | 초안(DRAFT) 생산발주 라인은 MRP의 "미확정 참고"에 넣지 않음 | 초안에는 스냅숏이 없어 소요량을 계산할 근거(BOM 버전·규칙 세트)가 고정되지 않음 | 초안도 임시 스냅숏을 계산하도록 `runMrp` 수정 |
| I-9 | 테이프(SHIPPING_UNIT)는 비례가 아니라 카톤 단위(PER_OUTER_BOX)로 계산 | 설계 표에 "비례"라 적혔지만 골든 숫자(16.000 m = 3.2 m × 5카톤, 600/400 분할 9.6/6.4 m)는 카톤 단위 결과와 같음. 단계로 규칙을 정함: OUTER_BOX·SHIPPING_UNIT → 카톤, INNER_BOX → 인박스, 나머지 → 비례 | `containerRuleForStage` |
| I-10 | 인박스 규칙에서 기준 수량이 인박스 입수로 나눠떨어지지 않으면 비례로 바꾸고 경고 | 나머지가 있으면 인박스 개수가 정의되지 않음 | — |
| I-11 | MRP의 리드타임·MOQ·배수는 공급 규칙 중 자재 단위(MATERIAL) 규칙에서만 가져옴. 없으면 기본값(리드타임 14일, MOQ·배수 없음) | 완제품별 규칙의 MOQ를 자재 합계에 쓰면 뜻이 맞지 않음 | `runMrp`의 `params` |
| I-12 | 완료 `sourceKey`는 DB 전체에서 유일(라인별이 아님) | 제조소 회신 번호를 그대로 쓰므로 전역 유일이 안전 | 유니크 인덱스를 (poLineId, sourceKey)로 |
| I-13 | `PackagingStage` 타입을 `bom`에서 `shared/stage.ts`로 옮김 | supply-rule이 bom을 import하지 않게(경계 유지) | — |
| I-14 | TypeScript 6.0.3 사용(7.0 아님) | dependency-cruiser 18.9가 TS 7.0 소스를 읽지 못함 | depcruise가 7.0을 지원하면 올림 |

## 3. 스키마에서 바뀐 점(`prisma/m7.prisma`, 주석 "구현 변경")

- `ItemKind`에 `GOODS`(상품) 추가. `Item`에 `category`, `stockUnit?`, `inventoryTracked` 추가(A21: 박스·테이프 일부는 재고관리 안 함).
- `UnitConversion`에 `verifiedBy?`, `verifiedAt?`(FF-17: 검증 안 된 환산은 확정 거부).
- `BomUploadBatch.header`(Json): 오류 보고서를 원본 머리글 순서로 만들기 위해.
- `BomSubComponent` 관계(세트 구성품).
- `ProcurementType` enum(WT_CONSIGNED / MANUFACTURER_TURNKEY / CUSTOMER_CONSIGNED).
- `SupplyRuleSet`에 `effectiveAt`, `supersededAt`(확정 시점 규칙 세트 찾기).
- `RequirementSnapshot.warnings`(Json). `RequirementLine`은 `bomLineId` 대신 `bomLineNo`(BOM 줄 id에 묶이지 않게; 스냅숏 자체가 값을 복사해 둠).
- `MrpRun`에 `draftReference`, `info`(Json). `MrpRunLine`에 `needDate?`, `orderByDate?`, `urgent`. `reservedOther`는 뺌(네팅 순서로 대신함).
- `ConsumptionPosting.unit`과 관계 추가.
- `ReconciliationIssue`에 `warehouseCode`, `resolvedAt`. `expected`·`diff`는 null 허용(음수 투영 재고 예외에는 기대값이 없음).
- `prisma/sql/m7_constraints.sql`: 설계의 부분 유니크 인덱스·잠금 트리거에 더해, 스냅숏 내용 불변(ACTIVE→SUPERSEDED만), 완료 수량 0 금지·누적 음수 금지 CHECK.

## 4. 실데이터(v2 양식)에서 찾은 것

- **인클리어 프리미엄 5P(MJPIP00501C0)에 라인 No. `5`가 두 번 있음(53행, 54행).** B03(라인 No. 중복)으로 이 완제품 하나가 막힙니다. 양식 수정이 필요합니다.
- 신규 45개 품목 등록과 구분 변경 2개를 ECOUNT에 반영한 뒤 기준: 29개 중 28개 통과, 1개(위 중복) 막힘.
- 구분 변경 2개를 반영하지 않으면 R02(완제품 구분이 [제품]이 아님)로 2개가 더 막혀 3개가 막힙니다.
- 통과한 28개는 모두 환산·공급 규칙 오류 없이 소요량 스냅숏을 만들 수 있습니다.

## 5. 테스트 결과 (2026-12-17)

전체 48건 통과, 실패 0건(7개 파일). DB 테스트는 임시 PostgreSQL 16에서 돌렸습니다.

| 파일 | 건수 | 통과 | 다루는 통과 기준 |
|---|---|---|---|
| test/m7-1/upload-golden.test.ts | 8 | 8 | FF-04, FF-05(초안 골든: F05 64, R01 168, R03 279, R05 21), FF-09, v2 실데이터, A30 |
| test/m7-1/approval-versioning.test.ts | 8 | 8 | FF-01(메모리), FF-02, FF-03, FF-08, B06~B08 |
| test/m7-2/requirement.test.ts | 3 | 3 | FF-21 골든 12개 값, FF-11(28개 완제품 × 50회 = 1,400회, 어긋남 0) |
| test/m7-2/flow.test.ts | 15 | 15 | FF-13~FF-19, FF-22, A18·A20·A21·A28·A32 |
| test/m7-2/mrp.test.ts | 4 | 4 | FF-12, A25·A26 네팅 |
| test/static/architecture.test.ts | 5 | 5 | FF-01(정적), FF-06/FF-20, FF-07, FF-10/FF-19, FF-23 |
| test/db/constraints.test.ts | 5 | 5 | FF-01, FF-03, FF-13, FF-16, FF-24 (DB 트리거·인덱스) |

추가 확인
- 제약 SQL을 빼고 DB 테스트를 돌리면 5건 모두 실패하는 것을 확인(테스트가 실제로 제약을 검사함).
- dependency-cruiser에 일부러 위반을 넣으면 7건을 잡는 것을 확인한 뒤 되돌림.
- `tsc --noEmit` 통과, `prisma validate` 통과.

돌리지 못한 것
- 실제 프로젝트의 Prisma 어댑터와 Next.js 라우트는 실행하지 않았습니다(저장소에 접근할 수 없음). 라우트 예시는 타입 검사만 했습니다.
- ECOUNT 실제 업로드 양식으로 차감 엑셀을 올려 보지 않았습니다(I-6).
