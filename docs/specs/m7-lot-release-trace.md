# WP-08A: 시장출하 판정과 LOT 추적 (Market Release Decision & LOT Traceability)

- 작성일: 2026-12-22
- 상태: 확정 (검토 보완 G-1~G-3, M-1~M-6, 결정 3건 반영)

## 1. 목적 및 범위
- 제조소 검사 결과(`QualityInspectionRecord`)와 **웨트러스트 시장출하 판정(`ReleaseDecision`)**을 명확히 분리한다. 기존 제조소 검사 `PASS`는 시장출하 `PASS`로 자동 전환하지 않는다.
- 사전 통제(`G-1` 출하 허가 LOT 목록 생성·통보)와 사후 통제(`G-2` 무판정 출하 사건 기록, `G-3` 사후 해소 경로 + ECOUNT 판매입력 엑셀 게이트)를 함께 제공한다.
- ECOUNT 판매입력 적요에 추적 키(`SCM:{생산발주번호}:{LOT}:{출하줄 키}`)를 기록해 전표에서 SCM LOT·생산발주·판정 이력으로 역조회한다.

## 2. 도메인 불변 규칙
1. **LOT 식별 규칙 (`M-3`)**:
   - 유일키 = `(manufacturerCode, itemCode, normalizedLotNo)`
   - 정규화: 앞뒤 공백 제거, 내부 연속 공백 단일화, 대문자 변환. **앞자리 `0`은 제거하지 않으며**, 앞자리 `0`만 다른 기존 LOT가 같은 제조소·품목에 존재하면 경고(`LEADING_ZERO_CONFLICT`)를 반환한다.
   - 분할 생산완료로 동일 LOT가 여러 번 등록되면 `totalCompletedQty`를 누적한다.
2. **증빙 없는 PASS 차단 (`M-1`)**:
   - 시장출하 `PASS` 판정은 `LotEvidence`가 1건 이상 등록되어 있어야 저장 가능하다 (`400 EVIDENCE_REQUIRED`).
   - 증빙 파일 업로드 시 서버에서 `fileSha256`을 계산해 저장한다.
3. **재인증 (결정 3)**:
   - 운영(`M7_USERS` 설정 시) 환경에서 시장출하 판정 저장 시 `password` 재입력을 필수로 검증한다 (`401 REAUTH_REQUIRED`).
   - 로컬 데모 모드(`master-demo`)에서는 `confirmText` 또는 간편 확인을 허용한다.
   - `MASTER` 1인 운영에서도 실제 판정자(`decidedByName`)를 별도로 기록한다.
4. **불변성 DB 트리거 (`M-2`)**:
   - `ReleaseDecision`, `LotEvidence`, `ShipmentExportLog`, `ShipmentBatchSplitLog`는 PostgreSQL `BEFORE UPDATE OR DELETE` 트리거로 SQL 직접 수정·삭제를 원천 거부한다 (`append_only()`).
   - `QualityInspectionRecord`의 `PATCH /api/m7/quality-records` 엔드포인트를 제거한다.
   - `ShipmentLine.batch`의 `onDelete: Cascade`를 `Restrict`로 변경해 출하 이력의 연쇄 삭제를 방지한다.
5. **출하 통제 (`G-1`~`G-3`, `M-4`)**:
   - **G-1 출하 허가 통보**: 현재 판정이 `PASS`인 LOT만 모아 제조소 발송용 "출하 가능 LOT 목록(.xlsx)"을 생성하고 `ReleaseNotice`에 기록한다.
   - **G-2 무판정 출하 사건**: 출하보고 업로드 시 연결 LOT의 최신 시장출하 판정이 `PASS`가 아니거나 LOT 미연결이면 `UnreleasedShipmentIncident` (`UNRELEASED_SHIPMENT`)를 자동 기록한다.
   - **G-3 해소 경로**: 사후 `PASS` 판정 후 사건에 처리 사유(`resolutionNote`)를 기록해 `RESOLVED_PASS`로 전환하면 엑셀 생성을 허용한다. `FAIL`은 `ESCALATED_RECALL`로 넘긴다.
   - **M-4 출하 수량 초과 경고**: LOT 누적 출하 수량 > LOT 누적 완료 수량이면 경고(`SHIPPED_EXCEEDS_COMPLETED`)를 반환한다.
6. **엑셀 내보내기 게이트 & 동시성 (`AC-01`~`AC-05`, `M-5`)**:
   - `GET`/`POST /api/m7/shipments/[id]/export` 모두 서버 트랜잭션(`FOR UPDATE` 잠금) 안에서 각 행의 최신 `ReleaseDecision`을 검사한다.
   - 기본 동작은 **배치 전체 차단**(`400 RELEASE_GATE_BLOCKED`, 차단 행 목록 반환)이며, 차단 행을 별도 보류 배치로 분리하고 PASS 행만 남기는 `POST /api/m7/shipments/[id]/split`(+ `ShipmentBatchSplitLog`)를 제공한다.
   - 엑셀 생성 시 사용한 `decisionId` 목록을 `ShipmentExportLog` + `ShipmentExportLine`에 기록해, `PASS` 후 `HOLD` 판정 시 영향받은 기존 엑셀 배치를 즉시 조회할 수 있다.
   - 모든 생성 행의 `비고(23열)`에 `SCM:{생산발주번호}:{LOT}:{출하줄 키}` 추적 키를 포함한다.
7. **LOT 이력 조회 & 미구현 단계 (`M-6`)**:
   - `GET /api/m7/lots/[id]/trace`는 생산완료·제조소검사·증빙·시장출하판정·출하허가통보·출하보고·엑셀생성·무판정사건을 타임라인으로 반환하며, 미구현 단계(반품·회수·정산)는 `implemented: false`로 명시한다.
   - `GET /api/m7/lots/[id]/gaps`는 실제 누락된 기록(증빙 없음, 시장출하 미판정, 미해소 무판정 출하 사건, 출하 수량 초과 등)만 반환해 미구현 단계와 구분한다.

## 3. 검수 기준 (AC-01 ~ AC-12)
- **AC-01·02**: LOT 3개(PASS·HOLD·FAIL) + LOT 미연결 1줄, 출하보고 5줄 → 전체 차단 시 파일 0개·차단 행 3줄 반환, 분리 실행 시 PASS 2줄 생성 + 차단 3줄 보류 배치 분리 기록.
- **AC-03·06**: 제조소 검사 `PASS`만으로 시장출하 `PASS` 자동 전환 불가, 출하 엑셀 차단 유지.
- **AC-05**: `HOLD` 판정 등록과 `export` 동시 실행 20회 반복 → `HOLD`가 먼저면 파일 0, `export`가 먼저면 `ShipmentExportLine.releaseDecisionId === 직전 PASS ID`이고 `HOLD` 후 영향 목록에 해당 배치 노출, 불일치 0건.
- **AC-08**: `npm run verify` 전체 통과, 건너뜀 0건.
- **AC-09**: 증빙 없는 LOT `PASS` 시도 → `400 EVIDENCE_REQUIRED` 거부.
- **AC-10**: `ReleaseDecision` SQL `UPDATE`/`DELETE` 직접 실행 → PostgreSQL 트리거 거부.
- **AC-11**: 허가 전 LOT 출하보고 → `UNRELEASED_SHIPMENT` 사건 1건 생성, 사후 증빙+`PASS` 및 사건 해소 사유 기록 후 엑셀 생성 통과.
- **AC-12**: 생성 엑셀 모든 행의 비고에 `SCM:{생산발주번호}:{LOT}:{출하줄 키}` 포함, 해당 키로 LOT·생산발주 역조회 성공.
