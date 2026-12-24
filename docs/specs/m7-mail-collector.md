# 기능 스펙: SCM 메일 자동 정기 수집 (IMAP 폴러 + 원본 .eml 보관 + 첨부 재시도)

## 1. 목표 및 범위
- 지정 IMAP 수신함(1순위: ECOUNT 웹메일 IMAP 직접 수집 / 2순위: 전용 IMAP 수신함 전달)을 정기적으로 읽어 기존 `ingestEmlBuffer` 파이프라인을 통해 `영업관리 > 주문현황 > 접수 대기`에 자동 등록한다.
- 자동 수집은 읽기 전용(`readOnly: true`, `peek: true`)으로 동작하며 원본 메일의 읽음 상태 변경·이동·삭제를 수행하지 않는다.
- 자동 수집에서는 주문 확정, 생산발주 전환, ECOUNT 게시판 첨부 자동 다운로드를 수행하지 않는다.

## 2. 데이터 모델
- `MailCollectorMailbox`: 수신함 연결 정보, 수집 주기(기본 5분), 최초 수집 시작일(`startFromDate`), `uidValidity`, `lastUid`, `rescanRequiredFrom`, 동시 실행 락(`isRunning`, `lockedAt`), 마지막 성공 시각, 최근 수집/실패 건수, 연속 실패·백오프(`backoffUntil`), 마지막 오류 단계·메시지.
- `MailCollectorMessage`: 원본 `.eml` 바이너리(`rawEmlBytes`), `rawSha256`, `(mailboxId, uidValidity, uid)` 고유 키, `messageId`, 첨부별 처리 결과(`attachmentResults`), 상태(`STORED`/`PROCESSED`/`PARTIAL_FAILED`/`FAILED`).
- `MailCollectorRun`: 정기/수동 실행 이력(`SUCCESS`, `AUTH_ERROR`, `CONNECTION_ERROR`, `PARTIAL_ERROR`, `SKIPPED_LOCKED`).

## 3. 핵심 규칙
1. **체크포인트 안전성 (AC-07)**: `lastUid`는 `MailCollectorMessage`(원본 `.eml`)와 첨부별 처리 상태가 DB에 저장된 뒤에만 갱신한다.
2. **동시성 제어 (AC-04)**: 한 수신함에서 정기 수집과 수동 `지금 수집`이 겹치면 락으로 중복 실행을 차단(`SKIPPED_LOCKED`)한다.
3. **UIDVALIDITY 변경·수신함 전환 (AC-08)**: `UIDVALIDITY`가 변경되면 기존 `lastUid`를 폐기하고 마지막 성공 구간을 겹쳐 재조회하며 `rescanRequiredFrom`을 운영 화면에 표시한다.
4. **첨부 일부 실패 재시도 (AC-06)**: 성공한 첨부는 유지하고 실패한 첨부 중 재시도 가능한 건만 저장된 `rawEmlBytes`에서 재처리한다. 크기 초과·손상 PDF·암호화 파일은 입력 교체 필요 사유를 기록한다.
5. **게시판 알림 PDF 연결 (AC-02)**: MASTER가 ECOUNT 게시판에서 받은 PDF를 기존 `BOARD_LINK` 큐 항목에 첨부하면 동일 큐 항목에서 파싱·중복·변경 검증이 이어진다.

## 4. 인수 기준 (Fitness Test)
- AC-01~AC-08 전체를 `tests/m7-mail-collector.test.ts`에서 검증하며 `npm run verify` + `npm run build`를 통과해야 한다.
