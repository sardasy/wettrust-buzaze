# WP-09: 모의회수 · 실제회수 및 통합 품질사건

- 작성일: 2026-12-22
- 기준 커밋: `38159c6` (WP-08A + WP-07 완료 상태)
- 범위: **LOT 1개 → 고객별 출하량 → 불변 실행 결과 보존** (재고 원장 불필요, 반품 미반영 표시)

## 1. 모의회수/실제회수 기록 필수 4요소
1. **걸린 시간 (`startedAt`, `completedAt`, `elapsedMs`)**: 실행 시작부터 회수 대상 확정 저장까지의 소요 시간을 기록한다.
2. **추적 완료율 (`traceCompletenessPct`)**:
   - `LOT와 ECOUNT 거래처코드(customerCode)가 모두 확정된 출하 수량 ÷ 전체 출하 수량 × 100`
   - 확인 대상 행(`unconfirmedLineCount > 0`)이 남아 있으면 100% 미만으로 산출되며, 이를 모의회수 합격 지표로 사용한다.
3. **고객별 연락 가능 여부 (`contactable`, `contactSource`)**:
   - ECOUNT 거래처(`Vendor` 마스터: `ecountVendorCode` + 연락처/담당자 정보)를 기준으로 각 회수 대상 고객의 연락 가능 여부를 판정한다.
4. **범위 한계 표시 (`scopeLimitationsJson`)**:
   - 모든 회수 실행 결과에 다음 3가지 한계를 고정 기록·표시한다:
     - `"1차 거래처까지만 추적 (도매처 2차 유통 미포함)"`
     - `"SCM 도입 이후 출하 기록만 포함"`
     - `"반품 미반영(수기 대장 참조)"`

## 2. 아키텍처 경계 조건
1. **불변성 (DB 트리거)**:
   - `RecallRun`, `RecallTargetLine`은 PostgreSQL `BEFORE UPDATE OR DELETE` 트리거(`append_only()`)로 수정·삭제를 원천 차단한다.
   - 다시 계산하려면 새 `RecallRun`을 생성하며, `asOfAt`(기준 시점) 이후에 새로 들어온 출하는 기존 저장 결과에 섞이지 않는다.
2. **모의회수·실제회수 단일 구조**:
   - `RecallRun.recallType` = `MOCK` | `ACTUAL`로 구분해 동일한 모델·API·화면 구조를 공유한다.
3. **품질사건 단일 모델 통합**:
   - WP-08A의 `UnreleasedShipmentIncident`에 `incidentType`(`UNRELEASED_SHIPMENT` | `QUALITY_DEFECT` | `CUSTOMER_COMPLAINT` | `HOLD_FOLLOWUP` | `RECALL_TRIGGER`)과 `description`을 추가하고 `shipmentLineId`를 선택값으로 열어, LOT 하나의 모든 품질·무판정 사건을 단일 테이블에서 관리한다.
4. **모듈 경계 (`dependency-cruiser`)**:
   - `src/modules/m7/recall/`과 `src/modules/m7/quality-incident/`는 `release`(읽기)만 참조할 수 있다.
   - **다른 어떤 모듈도 `recall`과 `quality-incident`를 import하지 않는다.**
   - 모든 `/api/m7/**` 핸들러는 `requireM7User` 세션을 필수로 확인한다 (`P1-6`).
