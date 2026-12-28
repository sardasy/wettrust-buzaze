# WETTRUST SCM 구현 차이 분석 보고서 (Implementation Gap)

- **작성일**: 2026-12-28
- **실행 모드 / 범위**: `MODE=AUTO`, `SCOPE=ALL`
- **기준 브랜치 / 커밋**: `main` @ `4633170` (자동 커밋·푸시 미수행)
- **기존 미추적 파일 (보존)**: `.claude/`, `fixtures/test-kit-2026-11/`
- **저장소 식별**: 단일 Next.js 15 + React 19 + TypeScript 5.8 + Prisma 6 + PostgreSQL 16 SCM 앱 (`wettrust-buzaze`). ONE·W.AI·AppSheet·외부 협력사 포털은 본 저장소 범위 밖.

## 1. 검증 결과 비교 (수정 전 기준선 vs 최종)

| 검증 항목 | 수정 전 (00단계 기준선) | 수정 후 (최종 검증) |
|---|---|---|
| 타입 검사 (`npm run typecheck`) | 통과 (오류 0건) | 통과 (오류 0건) |
| 의존성 경계 (`npm run check:deps`) | 통과 (위반 0건, 226 modules / 711 deps) | 통과 (위반 0건) |
| 전체 테스트 (`npm run verify`, `wettrust_buzaze` + 임시 스키마 격리) | **39개 파일 / 254개 테스트 통과** | **42개 파일 / 264개 테스트 통과** (실패 0, 건너뜀 0) + `npm run build` 통과 |

## 2. 저장소 정책 정합성 확인 (`AGENTS.md` 대조)

| 정책 항목 | 프롬프트/부록 제안 | 저장소 승인 기준 (`AGENTS.md`) | 처리 원칙 |
|---|---|---|---|
| 운영 인력·결재 | 작성자≠확정자 2인 분리 (T02) | **단일 담당자(MASTER) 1인 운영** + 감사 로그(`createdBy`, `decidedBy`, `adoptedBy`) | 기존 1인 운영 유지. 2인 분리 강제는 **확인 보류** |
| 3PL 물류 | 3PL 입고 vs 직수출 분기 (T09) | **파이온텍(3PL) 계약 해지**, 제조소 직납·직출하, 세종(`W-SJ`) 보관창고 | 3PL 입고변환 폐기 유지 (**범위 제외**) |
| ECOUNT 연동 | Open API 자동 전송 Outbox (T11·T12) | **엑셀 업로드 양식(23/22/13/27열) + 대사** 중심 운영 | ECOUNT Open API 미도입 (**범위 제외**, `outbox-recovery.ts` 제거) |
| ONE·W.AI·협력사 포털 | 협력사 격리(T01), W.AI 5개 GET(T17), MFA | 본 저장소는 사내 SCM 단독 앱 | 외부 시스템 소유 (**범위 제외**) |

## 3. 기능별 판정표 (01~08단계 전체 — 최초 판정 및 최종 판정 보존)

| 요구 ID | 단계 | 업무 동작 | 구현 근거 경로·심벌 | 검증 명령·결과 | 최초 판정 | 빠진 조건 | 조치·단계 | 최종 판정 |
|---|---|---|---|---|---|---|---|---|
| `01-01` | 01 | 서버 서명 세션 쿠키(`m7_session`)·SSO 인증 및 쓰기 API 보호 | `src/lib/m7-session.ts`, `src/lib/require-session.ts`, `src/modules/m7/planning-app/infra/runtime.ts` | `tests/api-write-auth.test.ts` (48), `master-session.test.ts` (5), `architecture.test.ts` (6) 통과 | 완료 | 없음 | 제외 (회귀만) | 완료 |
| `01-02` | 01 | 전체 API `GET` 핸들러 세션 인증(로그인 API 예외) 및 누락 방지 정적 검사 | 전 `src/app/api/**/route.ts` `GET` 핸들러(13곳 보강) | `tests/scm-phase1-3-audit-fixes.test.ts` (정적 전수 검사 + 401 확인) 통과 | 결함 | 비인증 `GET` 13곳 노출 | 01단계: 전 `GET`에 `requireSessionUser`/`requireM7User` 적용 + 정적 테스트 | 완료 |
| `01-03` | 01 | 협력사 포털 업체별 배정·첨부 격리 (T01) | 해당 없음 (사내 MASTER 1인 SCM) | 저장소 범위 실사 | 범위 제외 | 외부 협력사 포털 별도 시스템 | 제외 | 범위 제외 |
| `01-04` | 01 | W.AI 서비스 토큰·5개 허용 GET·금액/적요 차단 (T17) | 해당 없음 (W.AI 별도 시스템) | 저장소 범위 실사 | 범위 제외 | W.AI 별도 시스템 소유 | 제외 | 범위 제외 |
| `02-01` | 02 | 제조처 제출 → 내부 독립 확정 2인 분리 (T02) | `src/modules/m7/approval/index.ts` (BOM 승인 분리만 존재) | `AGENTS.md` §2.1 1인 MASTER 운영과 정책 충돌 | 확인 보류 | 2인 운영 전환 정책 승인 필요 | 보류 | 확인 보류 |
| `02-02` | 02 | 제조소 검사 vs 시장출하 판정 분리, COA 증빙 필수, 불변 이벤트, 취소 통보 | `src/app/api/m7/lots/[id]/decisions/route.ts`, `src/modules/m7/release/infra/service.ts` | `tests/m7/db/wp08a-lot-release-trace.test.ts` (7) 통과 | 완료 | 없음 | 제외 (회귀만) | 완료 |
| `02-03` | 02 | 생산완료 분할 입력·역분개 및 LOT 누계 실시간 계산 | `src/app/api/m7/production-lines/[id]/completions/route.ts`, `computeCompletedQtyByLotIds` | `tests/m7/m7-2/flow.test.ts` (15), `requirement.test.ts` (3) 통과 | 완료 | 없음 | 제외 (회귀만) | 완료 |
| `02-04` | 02 | 수량별 부분 합격/보류(T06) 및 특채 승인 잔량 소진(T07) | 미구현 (현재 LOT 단위 판정 + WP-09 품질사건/회수) | 부록 3 QA·생산 특채 권한·기준 미확정 | 확인 보류 | QA·생산 특채 정책 및 스키마 승인 필요 | 보류 | 확인 보류 |
| `02-05` | 02 | 생산완료 수량 정정(전체 역분개+재입력 1트랜잭션, `PrismaPlanningStore` tx 일관성, 다른 LOT 400 거부, 출하량 하회 409 차단, 목록 선택 UI·KST 기본값) (T18) | `src/modules/m7/planning-app/infra/prisma.ts`, `src/app/api/m7/production-lines/[id]/completions/route.ts`, `src/app/api/m7/overview/route.ts`, `src/components/m7/M7WorkbenchPanel.tsx` | `tests/scm-phase2-6-db.test.ts` (300 완료·250 출하 → 290 성공, 200은 409, 400 실패 시 롤백, 다른 LOT 400) 통과 | 결함 | 역분개·정정 시 출하량 하회 차단, 1트랜잭션 롤백 및 정정 UI 누락 | 02단계: 1트랜잭션 정정·tx 일관성·LOT 검증·인라인 목록 정정 UI | 완료 |
| `03-01` | 03 | BOM 버전 관리·확정 시 스냅숏 고정·투입 단계(`PackagingStage`) | `src/modules/m7/bom/`, `src/modules/m7/mrp/snapshot.ts` | `upload-golden.test.ts` (8), `approval-versioning.test.ts` (8) 통과 | 완료 | 없음 | 제외 (회귀만) | 완료 |
| `03-02` | 03 | LOT 중심 7단계 추적 타임라인 + 모의/실제 회수 연결 | `src/app/api/m7/lots/[id]/trace/route.ts`, `src/modules/m7/recall/` | `wp08a-lot-release-trace.test.ts`, `wp09-phase2-recall-mfds.test.ts` 통과 | 완료 | 없음 | 제외 (회귀만) | 완료 |
| `03-03` | 03 | 공통 자재·투입 LOT 단방향 정/역방향 계보 추적 + 순환·중복집계 차단 (T08) | `src/modules/m7/release/trace-graph.ts`, `rules.ts`, `lots/[id]/trace/route.ts` | `tests/scm-phase1-3-audit-fixes.test.ts` (순수 함수 단위 검증 통과; 실 DB 공정 활동 테이블 미연동) | 부분 구현 | 실제 DB 공정 활동(`lot_activity`) 저장·API 연동 미구현 | 03단계: 순수 탐색기 구현 + 구식 `RECALL` 표기 정리 | **부분 구현** |
| `04-01` | 04 | 원천 파일·전표 중복 방지(재고 스냅숏·출하보고·판매전표 대사) | `src/app/api/m7/stock/import/route.ts`, `src/app/api/m7/shipments/route.ts`, `src/modules/m7/ecount-recon/` | `m7-stock-import.test.ts` (8), `direct-logistics.test.ts` (8), `ecount-recon-boundaries.test.ts` (11) 통과 | 완료 | 없음 | 제외 (회귀만) | 완료 |
| `04-02` | 04 | 사급 발주 입고 초과입고·초과반품 차단 및 행별 상태 분리 | `src/modules/procurement/commands.ts` (`recordReceipt`), `PurchaseOrderPanel.tsx` | `tests/uat-high-priority-regressions.test.ts` (9) 통과 | 완료 | 없음 | 제외 (회귀만) | 완료 |
| `04-03` | 04 | 3PL 입고 vs 직수출 분기 (T09) | `AGENTS.md` §1 (3PL 폐기, 직출하 전용) | 저장소 정책 실사 | 범위 제외 | 3PL 파이온텍 계약 해지 | 제외 | 범위 제외 |
| `04-04` | 04 | 배분 확정 동시성 행 잠금(`FOR UPDATE`), 사유 없는 초과 409 / 사유 있는 초과 허용·기록 + 인라인 사유 입력 UI (T05) | `src/modules/allocation/service.ts`, `src/app/api/allocations/route.ts`, `src/components/procurement/AllocationLedgerPanel.tsx` | `tests/scm-phase2-6-db.test.ts` (2세션 동시 확정 1성공·1실패 잔량 50 + 사유 입력 시 허용·기록) 통과 | 결함 | 동시 확정 잠금·초과 사유 통제 누락 | 04단계: `FOR UPDATE` + 사유 기반 초과 허용/409 차단 + 인라인 사유 UI | 완료 |
| `04-05` | 04 | 세종→제조소 창고이동(수동 + MRP 권고 `mrpRunLineIds`) 품목코드 순 잠금·선중복 건너뜀·가용재고 초과 409 차단 (T10) | `src/app/api/m7/transfers/route.ts` | `tests/scm-phase2-6-db.test.ts` (수동·MRP 잔량 150 409 + 기존 1건 처음/중간/끝 혼합 시 신규 2건 저장·`skipped=1`) 통과 | 결함 | 수동·MRP 이동 시 세종 가용잔량 검증·잠금 및 트랜잭션 내 중복 처리 누락 | 04단계: 품목코드 순 advisory lock + 선중복 검사 + 잔량 검증 409 차단 | 완료 |
| `04-06` | 04 | 재고 스냅숏 기준일 이전 `EXPORTED` 이동 이중 차감 방지 | `src/modules/m7/mrp/netting.ts`, `src/modules/m7/planning-app/infra/prisma.ts` | `tests/m7/m7-2/mrp.test.ts` (5) 통과 (`4633170`) | 완료 | 없음 | 제외 (회귀만) | 완료 |
| `05-01` | 05 | 유상(`PAID`)/무상(`FREE`) 구분 및 기안용 부자재 리스트 합계 일치 | `src/modules/closing/draft-excel.ts`, `src/modules/closing/erp-draft.ts` | `tests/fitness-nov2026.test.ts` (5), `tests/erp-draft.test.ts` (1) 통과 | 완료 | 없음 | 제외 (회귀만) | 완료 |
| `05-02` | 05 | 사급 차감 전기·음수재고 예외 및 제조소 월말 재고대조 | `src/modules/m7/consumption/`, `src/app/api/m7/stock/monthly-recon/route.ts` | `direct-logistics.test.ts` (8), `input-validation-and-recon.test.ts` (4) 통과 | 완료 | 없음 | 제외 (회귀만) | 완료 |
| `05-03` | 05 | 1차 마감 R10 미검증 표기 (T16 1차 완료 · 2차 R10 본체·실지급은 보류) | `src/modules/closing/reconcile.ts`, `src/modules/closing/types.ts` | `tests/scm-phase4-8-unit.test.ts` (`r10ReceiptVerificationStatus: "NOT_VERIFIED_PHASE1"`) 통과 | 부분 구현 | 2차 R10 입고 대비 청구 차단·실지급 분리 미승인 | 05·06단계: 1차 R10 미검증 표기 추가 (2차 보류) | 완료 (1차) / 확인 보류 (2차) |
| `06-01` | 06 | 11월 10개사 138,955,482원 3자 대사·중복 승인번호·귀속월·구 주소 감지 | `src/modules/closing/reconcile.ts`, `src/modules/closing/service.ts` | `tests/fitness-nov2026.test.ts` (5), `closing-two-way.test.ts` (3), `slice1-failure.test.ts` (5) 통과 | 완료 | 없음 | 제외 (회귀만) | 완료 |
| `06-02` | 06 | 무상 판정에 명시 유·무상 열(`paymentTypeExplicit`) 포함, 단가 0원 자동 `FREE`는 근거 불인정 (T13) | `src/modules/closing/internal-parser.ts`, `reconcile.ts`, `service.ts`, `prisma/schema.prisma` | `tests/scm-phase4-8-unit.test.ts` (명시 FREE 인정, 자동 FREE 미확인 검출) 통과 | 결함 | 명시 유·무상 열 vs 단가 0원 자동 FREE 구분 누락 | 06단계: `paymentTypeExplicit` 도입 + 미확인 검출 | 완료 |
| `06-03` | 06 | 마감 확정(`CLOSED`) 조건부 갱신·확정자/시각 저장·확인 창 UI, 업로드 시 `DRAFT` 리셋, `CLOSED` 시 명세서 업로드/재대사/배분 409 잠금 및 저장 결과 기반 기안 엑셀 출력 (T14·T19) | `prisma/schema.prisma`, `src/modules/closing/service.ts`, `src/modules/statement/service.ts`, `src/modules/allocation/service.ts`, `src/app/api/closing/periods/[id]/confirm/route.ts`, `src/components/ClosingWorkbench.tsx` | `tests/scm-phase2-6-db.test.ts` (재업로드→DRAFT→확정 거부, `CLOSED` 후 기안 엑셀·대사결과 불변, 명세서·배분 409) 통과 | 미구현 | 마감 확정·잠금·재업로드 상태 초기화·확인 UI 부재 | 06단계: 마감 확정·잠금·저장 결과 엑셀·확인 창 구현 | 완료 |
| `06-04` | 06 | 10월 반려 5건·빈 계산서·전월 중복·수정계산서 순액 검증 (T15) | `src/modules/closing/reconcile.ts`, `tests/scm-phase4-8-unit.test.ts` | 중복·타월·수정계산서 순액만 일부 모의 통과 (10월 원본 반려 5건·빈 계산서 미실행) | 검증 부족 | 10월 원본 파일 부재 | 06단계: 일부 모의 시험 보강 (원본 확인 보류) | 확인 보류 (일부 모의 통과 / 원본 미실행) |
| `07-01` | 07 | 결정적 우선순위 매칭(정확 코드→승인 별칭→정규화 명칭) 및 스캔 PDF OCR 검토 큐 | `src/modules/master/matcher.ts`, `src/modules/m7/consumption/stock-bom-match.ts`, `src/lib/po-pdf-ocr.ts` | `m7-stock-bom-match.test.ts` (2), `po-pdf-ocr.test.ts` (2), `m7-order-intake-queue.test.ts` (7) 통과 | 완료 | 없음 | 제외 (회귀만) | 완료 |
| `07-02` | 07 | 로컬 임베딩 의미 검색 상위 3개 후보 추천 및 수정시간 평가 | 미구현 (별도 임베딩 모델·평가셋 없음) | 00단계 실사 | 확인 보류 | 임베딩 모델·정답 평가셋 확보 후 진행 | 보류 | 확인 보류 |
| `08-01` | 08 | ECOUNT 업로드 양식(23/22/13/27열)·행 잠금 중복 방지·배치 이력 | `src/modules/ecount-adapter/`, `src/modules/m7/planning-app/infra/` | `fitness-slice2-ecount-upload.test.ts` (2), `m7-stock-import.test.ts` (8), `workflow-regressions.test.ts` (10) 통과 | 완료 | 없음 | 제외 (회귀만) | 완료 |
| `08-02` | 08 | ECOUNT Open API Outbox 복구 상태 머신·킬스위치 (T11·T12) | `outbox-recovery.ts` 제거 (FILE 업로드 운영) | ECOUNT Open API 미도입 | 미구현 | ECOUNT Open API 별도 도입 범위 | 08단계: 코드·테스트 제거 후 범위 제외 | **범위 제외** |

## 4. 최초 vs 최종 판정 집계 (총 29건)

| 구분 | 최초 판정 (00단계) | 최종 판정 | 비고 |
|---|---:|---:|---|
| 완료 | 13 | **20** | 기존 완료 13 + 결함 수정 5 (`01-02`, `02-05`, `04-04`, `04-05`, `06-02`) + 신규 구현 2 (`05-03` 1차, `06-03`) |
| 검증 부족 | 1 | **0** | `06-04` 일부 모의 시험 보강 후 원본 확인 보류로 이동 |
| 부분 구현 | 2 | **1** | `03-03` (순수 계보 탐색기만 구현, DB 공정 활동 미연동) |
| 결함 | 5 | **0** | 5건 전량 수정 및 회귀 테스트 통과 |
| 미구현 | 2 | **0** | `06-03` 완료, `08-02` 범위 제외 |
| 확인 보류 | 3 | **4** | `02-01`, `02-04`, `07-02`, `06-04`(10월 원본 미실행) |
| 범위 제외 | 3 | **4** | `01-03`, `01-04`, `04-03`, `08-02` |
| **합계** | **29** | **29** | 일치 |
