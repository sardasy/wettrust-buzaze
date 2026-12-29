# 기능 스펙: 발주서 접수 대기 큐 및 원본 문서 보관 (1단계)

> **개정 (2026-12-28, [ADR-003](../adr/ADR-003-order-change-apply.md))**: 변경·취소 요청은 확인과 동시에 주문에 적용한다. R-1의 비교 기준은 마지막으로 적용한 발주서다. 상태 `NEEDS_PRODUCTION_ADJUST`를 추가했다. 상세: [m7-order-change-apply.md](./m7-order-change-apply.md)

- 기준 커밋: `c99a67e`
- 선행 스펙: [m7-order-intake.md](./m7-order-intake.md) (본 스펙이 중복·변경·원본 보관 규칙을 확장·개정함)

## 1. 목표 및 범위 (1단계)
- 직접 업로드 및 향후 메일/게시판 수집 발주서를 **공통 원본 저장소(`OrderIntakeDocument`)**와 **접수 대기 큐(`OrderIntakeQueueItem`)**로 통합한다.
- 자동 접수 없이 **MASTER 확인 후에만** `CustomerOrder`를 생성한다.
- 메일 수집기(2단계)·ECOUNT 게시판 알림(3단계)은 별도 `infra` 어댑터로 연결할 수 있도록 도메인 경계(`src/modules/m7/order-intake/`)와 데이터 구조를 먼저 완성한다.

## 2. 핵심 도메인 규칙
1. **원본 PDF DB 보관 (P-1, R-7)**
   - 직접 업로드(`POST /api/m7/production-orders/parse-pdf` 또는 `POST /api/m7/intake-queue`) 시 서버가 원본 바이트를 `OrderIntakeDocument`(PostgreSQL `Bytes`)에 저장하고 `documentId`를 발급한다.
   - 주문 접수는 클라이언트가 보낸 해시가 아니라 서버가 발급한 `documentId`(또는 `queueItemId`)를 기준으로 수행한다.
   - `GET /api/m7/intake-documents/[id]/download`로 언제든 원본 PDF를 내려받아 SHA-256을 검증할 수 있다.
2. **고객 식별 및 주문 유일키 (P-6)**
   - 고객 식별 키(`customerKey`) 우선순위: `사업자번호(BIZ:숫자10자리)` > `ECOUNT 거래처코드(EC:코드)` > `정규화 고객명(NAME:공백·법인격 제거)`.
   - `CustomerOrder` 유일키는 `(customerKey, normalizedOrderNo)`로 관리한다. (`㈜노블스`와 `주식회사 노블스`가 같은 사업자번호·주문번호면 동일 고객·동일 주문으로 판정)
3. **파싱 확인 필요 서버 검증 (P-5, R-2)**
   - 아래 중 하나라도 해당하면 `READY_TO_ACCEPT`가 아닌 `NEEDS_PARSE_REVIEW`로 분류하며, 보정 없이 바로 접수할 수 없다:
     - `partialParseBlocked === true` (표 일부만 읽힘)
     - 분할 납기 감지 (`hasSplitDelivery === true`, 2개 이상 납기 표현 존재 시 원문 표시)
     - 월 단위 납기 추정 (`hasMonthOnlyDue === true`)
     - 미매칭 품목 또는 `needsQtyReview === true` / `ea <= 0` 행 존재
     - 필수값(`orderNo`, `customerName`, `dueDate`) 누락 또는 SPF/DKIM 불일치
4. **중복·변경본·취소 후 재발행·생산발주 대조 (P-2, P-3, R-1, R-3)**
   - 기존 `CustomerOrder`와 같은 `(customerKey, normalizedOrderNo)`로 새 문서가 들어오면:
     - 기존 주문이 `CANCELLED`이면 새 주문을 자동 생성하지 않고 `NEEDS_CHANGE_CONFIRM`(취소 후 재발행 확인)으로 적재한다.
     - 기존 주문이 활성(`RECEIVED`/`CONVERTED`)이면 **새 파싱값 ↔ 기존 원본의 파싱값(`parsedSnapshot`)**을 비교한다(R-1).
       - 파싱값이 동일하면 `DUPLICATE_LINKED` 후보(중복 연결)로 안내하고, 접수 요청 시 200 + 기존 주문을 반환한다(R-3).
       - 파싱값이 다르면(수량·납기·품목 변경) `NEEDS_CHANGE_CONFIRM`으로 적재하며, 화면에는 원본 파싱값 차이와 현재 접수 확정값 차이를 함께 표시한다. 기존 확정 생산발주·BOM 스냅숏은 절대 자동 수정하지 않는다.
   - 기존 `CustomerOrder`는 없지만 `ProductionOrder.orderNo`가 이미 존재하면 `linkedProductionOrderId`로 대조·연결하여 중복 생산발주 생성을 막는다(P-3, AC-11).
   - 생산발주 화면의 PDF 직접 등록도 접수 큐로 통합한다(P-3).
5. **본문 확인 필요 (P-4)**
   - 첨부 없는 취소·변경 요청 메일(또는 수기 본문 등록)은 `NEEDS_BODY_REVIEW`로 큐에 적재하여 MASTER가 기존 주문에 연결·종결할 수 있다.
6. **큐 상태 전이표 (P-7)**
   - 초기 상태: `READY_TO_ACCEPT` | `NEEDS_PARSE_REVIEW` | `NEEDS_BODY_REVIEW` | `NEEDS_CHANGE_CONFIRM`
   - 허용 전이:
     - `READY_TO_ACCEPT` → `ACCEPTED`, `DUPLICATE_LINKED`, `EXCLUDED`
     - `NEEDS_PARSE_REVIEW` → `READY_TO_ACCEPT`(보정 후), `ACCEPTED`(보정값 제출 시), `DUPLICATE_LINKED`, `EXCLUDED`
     - `NEEDS_BODY_REVIEW` → `CHANGE_CONFIRMED`, `NEEDS_PRODUCTION_ADJUST`, `DUPLICATE_LINKED`, `EXCLUDED`
     - `NEEDS_CHANGE_CONFIRM` → `CHANGE_CONFIRMED`, `NEEDS_PRODUCTION_ADJUST`, `DUPLICATE_LINKED`, `EXCLUDED`
     - `NEEDS_PRODUCTION_ADJUST` → `CHANGE_CONFIRMED`
     - `READY_TO_ACCEPT`·`NEEDS_PARSE_REVIEW` → `NEEDS_CHANGE_CONFIRM` (접수 시 같은 주문이 이미 있고 내용이 다를 때)
   - 종료 상태: `ACCEPTED`, `DUPLICATE_LINKED`, `CHANGE_CONFIRMED`, `EXCLUDED` (재수집 시 동일 SHA-256/출처 제외 건은 다시 뜨지 않음)
7. **불변 수정 이력 & ECOUNT 주문서 번호 (R-4, R-9)**
   - `CustomerOrder.parsedSnapshot`은 불변으로 유지한다.
   - `PATCH /api/m7/customer-orders/[id]`로 품번·수량·ECOUNT 주문서 번호(`ecountOrderNo`)·상태를 변경할 때마다 `CustomerOrderEditLog`(필드·전·후·수정자·시각)를 추가 기록한다.
8. **모듈 경계 (R-10)**
   - 신규 모듈 `src/modules/m7/order-intake/`를 추가하며 `infra/` 외부에서는 `@prisma/client`/`pg`를 import하지 않는다.
   - `mrp`, `production-order`, `release`, `consumption`, `bom`은 `order-intake`를 import하지 않는다 (`dependency-cruiser` 검증).

## 3. 인수 기준 (Fitness Test)
- **AC-01**: 노블스 PDF(`novels-23-1212-01`) 큐 등록 시 주문 0건, MASTER 접수 확정 후 1건(2행, 10,368 EA, 납기 `2024-02-06`).
- **AC-03**: 동일 PDF 동시 접수 20회 실행 시 주문 1건, 수신 출처(큐 이력) 모두 보존.
- **AC-04**: 수량 변경 PDF / 납기 변경 PDF / 본문 취소 메일 / 취소 후 재발행 4종 모두 `NEEDS_CHANGE_CONFIRM` 또는 `NEEDS_BODY_REVIEW`로 적재되며 기존 확정 생산발주·스냅숏 변경 0건.
- **AC-10**: 직접 업로드로 접수한 주문의 원본 PDF 다운로드 SHA-256이 원본과 정확히 일치.
- **AC-11**: 기존 생산발주번호와 일치하는 PDF 도착 시 기존 생산발주에 연결(`DUPLICATE_LINKED`), 새 주문·생산발주 0건.
- **AC-12**: `novels-26-1106-N`(분할 납기) 수신 시 `hasSplitDelivery=true`, `NEEDS_PARSE_REVIEW` 분류(접수 가능 금지).
- **AC-13**: `㈜노블스`와 `주식회사 노블스`(동일 사업자번호·주문번호) → 동일 `customerKey`로 주문 1건 유지.
- **AC-14**: 발주서 아닌 PDF → 사유 입력 후 `EXCLUDED`, 동일 파일 재등록 시 제외 이력 유지(재노출 방지).
