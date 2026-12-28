# WETTRUST SCM 단계별 개발 진행 현황 (Implementation Progress)

- **기준 커밋**: `main` @ `4633170` → 작업 브랜치 `fix/scm-audit-20261228` (로컬 커밋 전용, 원격 푸시 미수행)
- **최종 갱신**: 2026-12-28
- **현재 상태 / 재개 지점**: **승인된 로컬 수정·UI 보강·검증(`npm run verify` + `npm run build`) 전체 완료.** 추가 진행은 보류 항목의 정책·원본 샘플 확보 후 재개.

## 1. 개발 대상 처리 현황

| 순서 | 단계 | 요구 ID | 작업 요약 | 구분 | 변경 파일 | 검증 결과 | 상태 |
|---|---|---|---|---|---|---|---|
| 1 | 01 | `01-02` | 로그인 API 제외 전체 `GET` 핸들러(13곳) 세션 인증 적용 + 누락 방지 정적 테스트 | 결함 수정 | `src/app/api/**/route.ts` (13개 GET) | `tests/scm-phase1-3-audit-fixes.test.ts` 통과 | 완료 |
| 2 | 02 | `02-05` | 생산완료 수량 정정(1트랜잭션·`PrismaPlanningStore` tx 일관성·다른 LOT 400·출하량 하회 409·목록 선택 UI·KST 기본값, T18) | 결함 수정 | `planning-app/infra/prisma.ts`, `completions/route.ts`, `overview/route.ts`, `M7WorkbenchPanel.tsx` | `tests/scm-phase2-6-db.test.ts` (임시 스키마) 통과 | 완료 |
| 3 | 03 | `03-03` | 순수 단방향 LOT 계보 탐색기(`trace-graph.ts`, T08) + 구식 `RECALL` 표기 정리 | 부분 구현 | `src/modules/m7/release/trace-graph.ts`, `rules.ts`, `index.ts`, `lots/[id]/trace/route.ts` | `tests/scm-phase1-3-audit-fixes.test.ts` 통과 | **부분 구현** (DB 공정 활동 미연동) |
| 4 | 04 | `04-04` | `decideAllocation` `FOR UPDATE` 잠금, 사유 없는 초과 409 / 사유 있는 초과 허용·기록 + 인라인 사유 입력 UI (T05) | 결함 수정 | `allocation/service.ts`, `index.ts`, `api/allocations/route.ts`, `AllocationLedgerPanel.tsx` | `tests/scm-phase2-6-db.test.ts` (임시 스키마) 통과 | 완료 |
| 5 | 04 | `04-05` | 수동 + MRP 권고(`mrpRunLineIds`) 세종 창고이동 품목코드 순 잠금·선중복 건너뜀·잔량 검증 409 차단 (T10) | 결함 수정 | `src/app/api/m7/transfers/route.ts` | `tests/scm-phase2-6-db.test.ts` (임시 스키마) 통과 | 완료 |
| 6 | 05·06 | `05-03` | 1차 매입마감 응답에 `r10ReceiptVerificationStatus: "NOT_VERIFIED_PHASE1"` 표기 (T16 1차) | 신규 기능 (1차) | `src/modules/closing/types.ts`, `reconcile.ts` | `tests/scm-phase4-8-unit.test.ts` 통과 | 완료 (1차) |
| 7 | 06 | `06-02` | 유·무상 열(`paymentTypeExplicit`) 명시 FREE 인정, 단가 0원 자동 FREE 근거 불인정 (T13) | 결함 수정 | `prisma/schema.prisma`, `internal-parser.ts`, `types.ts`, `reconcile.ts`, `service.ts` | `tests/scm-phase4-8-unit.test.ts` 통과 | 완료 |
| 8 | 06 | `06-03` | 마감 확정 조건부 갱신·확정자/시각·확인 창 UI, 업로드 시 `DRAFT` 리셋, `CLOSED` 시 명세서/재대사/배분 409 잠금 + 저장 결과 기안 엑셀 (T14·T19) | 신규 기능 | `prisma/schema.prisma`, `closing/service.ts`, `statement/service.ts`, `allocation/service.ts`, `confirm/route.ts`, `ClosingWorkbench.tsx` | `tests/scm-phase2-6-db.test.ts` (임시 스키마) 통과 | 완료 |
| 9 | 06 | `06-04` | 중복 승인번호·타월 혼입·수정계산서 순액 일부 모의 시험 보강 (T15) | 시험만 보강 | `tests/scm-phase4-8-unit.test.ts` | 일부 모의 통과 / 10월 원본 미실행 | 확인 보류 |
| 10 | 08 | `08-02` | `outbox-recovery.ts` 및 해당 테스트 제거 (ECOUNT Open API 미도입) | 제거 | `src/modules/ecount-adapter/index.ts` | `outbox-recovery.ts` 삭제 완료 | **범위 제외** |

## 2. T01~T19 인수시험 결과표 (중복 집계 없음)

| ID | 실제 시험명 / 근거 | 기대값 | 관측값 | 결과 |
|---|---|---|---|---|
| T01 | 외부 협력사 포털 배정·첨부 격리 | 사내 MASTER 1인 SCM 범위 밖 | 별도 시스템 미존재 | 적용 제외 |
| T02 | 제조처 제출 vs 내부 독립 확정 2인 분리 | `AGENTS.md` §2.1 1인 운영 정책 충돌 | 정책 확정 전 보류 | 미실행 (정책 보류) |
| T03 | T02 확정 후 250개 입고 연결 시나리오 | T02 선행 조건 미실행 | 미실행 | **미실행** |
| T04 | §2 실재고 800·미귀속 350 연결 및 전망 1,450 | 전용 대사대기/전망치 인수시험 미실행 | 미실행 | **미실행** |
| T05 | `tests/scm-phase2-6-db.test.ts` (`04-04 (T05 + 항목1)`) | 250 발주에 200씩 동시 확정 → 1성공·1실패(잔량 50, 409), 사유 입력 시 허용·기록 | 기대값 일치 | 통과 |
| T06 | 수량별 부분 합격/보류 | 부록 3 QA·생산 기준 미확정 | 정책 보류 | 미실행 (정책 보류) |
| T07 | 특채 승인 잔량 소진 | 부록 3 QA·생산 특채 권한 미확정 | 정책 보류 | 미실행 (정책 보류) |
| T08 | `tests/scm-phase1-3-audit-fixes.test.ts` (`03-03 (T08)`) | CT-007→A·B 도달, BK-01→A만 도달, 순환·출하행 중복 차단 | 순수 함수 단위 검증 통과 (DB 공정 활동 미연동) | 통과 (단위) |
| T09 | 3PL 입고 vs 직수출 분기 | `AGENTS.md` §1 파이온텍 3PL 계약 해지 완료 | 직출하 전용 운영 | 적용 제외 |
| T10 | `tests/scm-phase2-6-db.test.ts` (`04-05 (T10 + 항목4)`) | 세종 1,000에서 수동 600·250 후 수동 200·MRP 200 모두 409(잔량 150) | 수동·MRP 모두 `409 INSUFFICIENT_SEJONG_STOCK`, `availableQty=150` | 통과 |
| T11 | ECOUNT Open API 멱등키 충돌 | `08-02` 범위 제외 (FILE 업로드 운영) | `outbox-recovery.ts` 제거 | **적용 제외** |
| T12 | ECOUNT Open API 응답 유실·복구 | `08-02` 범위 제외 (FILE 업로드 운영) | `outbox-recovery.ts` 제거 | **적용 제외** |
| T13 | `tests/scm-phase4-8-unit.test.ts` (`T13`) | 유·무상 열 명시 FREE 인정, 단가 0원 자동 FREE 미확인 검출 | `unverifiedFreePriceCount`: 명시 0 / 자동 1 | 통과 |
| T14 | `tests/fitness-nov2026.test.ts` (5) + `tests/scm-phase2-6-db.test.ts` (`06-03`) | 11월 픽스처 138,955,482원 재현 + 무효 계산서 확정 409 차단 | 픽스처·모의 통과 (실제 원본 23쪽 대조 전) | **모의 통과** |
| T15 | `tests/scm-phase4-8-unit.test.ts` (`T15 (일부 모의)`) | 중복 승인번호·타월 혼입 차단 + 수정계산서 순액 990,000원 | 중복·타월·수정계산서 순액만 통과 (10월 원본 반려 5건·빈 계산서 미실행) | **일부 모의 통과** |
| T16 | `tests/scm-phase4-8-unit.test.ts` (`T13` 내 1차 표기 검증) | 1차 마감에 발주·입고(R10) 미검증 표기 | `r10ReceiptVerificationStatus="NOT_VERIFIED_PHASE1"` (2차 R10 차단 보류) | 1차 통과 / 2차 보류 |
| T17 | W.AI 토큰·5개 허용 GET·금액/적요 차단 | W.AI 별도 시스템 소유 | 본 저장소 범위 밖 | 적용 제외 |
| T18 | `tests/scm-phase2-6-db.test.ts` (`02-05 (T18 + 항목2)`) | 300 완료·250 출하 → 290 정정 201 성공(1트랜잭션), 200 정정 409 차단 | 200→`409 SHIPPED_QTY_EXCEEDS_COMPLETED`, 290→`201` (`completedQty=290`) | 통과 |
| T19 | `tests/scm-phase2-6-db.test.ts` (`06-03 (T14 · T19 + 항목6)`) | `CLOSED` 확정자·시각 저장 + 재대사·배분 재실행/확정/거절 409 잠금 | `confirmedBy`/`confirmedAt` 저장, 4개 경로 모두 `409 PERIOD_LOCKED` | 통과 |

## 3. 개발 DB 잔여 테스트 데이터 보고 (삭제 미수행)

임시 스키마 전환 이전에 `wettrust_buzaze` 개발 DB에 생성된 append-only 잔여 데이터 목록(요청에 따라 삭제하지 않고 보고만 수행):
- **`ProductionOrder` (`M7-T18-AUDIT*`, 3건)**:
  - `M7-T18-AUDIT727736` (`id: cmy6lv2ru000utd9ss2l5jdjl`, 완료 `SK-T18-AUDIT727736` 300 EA)
  - `M7-T18-AUDIT783503` (`id: cmy6lw9hb000otd3gqhuiyzab`, 완료 `SK-T18-AUDIT783503` 300 EA)
  - `M7-T18-AUDIT814039` (`id: cmy6lwxau000wtd4c6iv1ryzx`, 완료 `SK-T18-AUDIT814039` 300 EA)
- **`Lot` (`LOT-T18-AUDIT*`, 3건)**:
  - `LOT-T18-AUDIT727736` (`id: cmy6lv2rl000std9sfcxc7wse`, `FG-T18-AUDIT727736`, `DIA`)
  - `LOT-T18-AUDIT783503` (`id: cmy6lw9h9000mtd3ggiwnz1rg`, `FG-T18-AUDIT783503`, `DIA`)
  - `LOT-T18-AUDIT814039` (`id: cmy6lwxaq000utd4cwcq90zhe`, `FG-T18-AUDIT814039`, `DIA`)
