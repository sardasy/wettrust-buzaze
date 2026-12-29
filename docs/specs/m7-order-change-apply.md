# 기능 스펙: 발주 변경·취소 적용

- 결정: [ADR-003](../adr/ADR-003-order-change-apply.md)
- 선행 스펙: [m7-order-intake-queue.md](./m7-order-intake-queue.md)

## 1. 목표
- 고객이 보낸 수량·납기 변경과 취소가 주문에 반영되지 않은 채 생산발주로 넘어가는 일을 없앤다.

## 2. 입력
- 메뉴 위치: `영업관리 > 주문현황 > 발주서 접수 대기 큐`
- 대상: `NEEDS_CHANGE_CONFIRM`(변경 발주서), `NEEDS_BODY_REVIEW`(본문 요청), `NEEDS_PRODUCTION_ADJUST`(생산발주 조정 필요)

## 3. 기대 동작
| 처리 | 전환 전 주문(`RECEIVED`) | 취소된 주문(`CANCELLED`) | 전환된 주문(`CONVERTED`) |
|---|---|---|---|
| `APPLY` | 바뀐 값만 반영 + 이력 → `CHANGE_CONFIRMED` | `RECEIVED`로 되살리고 반영 → `CHANGE_CONFIRMED` | 변경 0건 → `NEEDS_PRODUCTION_ADJUST` |
| `CANCEL_ORDER` | `CANCELLED` + 이력 → `CHANGE_CONFIRMED` | 변경 0건 → `CHANGE_CONFIRMED` | 변경 0건 → `NEEDS_PRODUCTION_ADJUST` |
| `REJECT` | 변경 0건 → `CHANGE_CONFIRMED` | 같음 | 같음 |
| `PRODUCTION_ADJUSTED` | 사용 불가 | 사용 불가 | `NEEDS_PRODUCTION_ADJUST` → `CHANGE_CONFIRMED` |

- 본문 메일은 제목·본문의 주문번호가 기존 주문 1건과 정확히 일치하면 자동 연결한다. 아니면 담당자가 주문번호를 지정한다.
- 접수 가능 상태의 발주서를 접수할 때 같은 주문이 이미 있고 내용이 다르면 중복으로 닫지 않고 `NEEDS_CHANGE_CONFIRM`으로 돌린다.

## 4. 예외 & 절대 일어나면 안 되는 오류
- 분할 납기, 월 단위 납기, 일부만 읽힌 표, SPF/DKIM 실패 발주서는 적용할 수 없다(`400 CHANGE_NOT_APPLICABLE`).
- 스캔(OCR) 발주서는 원본 대조 확인 후에만 적용한다(`400 ORIGINAL_CHECK_REQUIRED`).
- 더 나중에 받은 변경이 이미 적용됐으면 이전 변경은 적용할 수 없다(`409 STALE_CHANGE`).
- EA 없이 PCS만 바뀌면 기존 EA를 그대로 믿지 않고 `EA 수량 확인 필요`로 돌린다(PCS 자동 대입 금지).

## 5. 완료 기준 (Fitness Test — `tests/m7/db/order-change-apply.test.ts`)
- **FF-CHG-1**: 미처리 변경이 있는 주문 전환 → `409`, 생산발주 0건
- **FF-CHG-2**: 96 → 192 적용 후 전환 → 생산발주 192 EA, 수정 이력 기록, 최초 원본 불변
- **FF-CHG-3**: 취소 적용 → `CANCELLED`, 이후 전환 차단
- **FF-CHG-4**: 전환된 주문 → 주문·생산발주·스냅숏 변경 0건, 큐 항목 열린 상태 유지
- **FF-CHG-5**: 적용과 전환 동시 실행 20회 → 옛 수량 생산발주와 "적용됨"이 함께 남는 경우 0건
- **FF-CHG-6**: 주문에 연결되지 않은 본문 메일 → 주문을 지정해야 처리 가능
- **FF-CHG-7**: `npm run verify` 통과, 경계 위반 0건
