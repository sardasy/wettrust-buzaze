# WP-07: 출하 조회 · LOT별 출하량 · ECOUNT 판매전표 대사

- 작성일: 2026-12-22
- 기준 커밋: `05ed351` (WP-08A 완료 상태)
- 범위 조정: **고객 반품·반품전표 대사는 이번 범위에서 제외**하고 당분간 수기(엑셀 반품대장)로 운영한다.
  - 수기 반품대장 고정 열: `반품일, ECOUNT 거래처코드, 품목코드, LOT, 수량, 원출하 출하보고 번호·출하일, 사유, 입고처, 처리 상태`
  - WP-09 모의회수·LOT별 출하량은 반품을 차감하지 않은 출하량으로 산출하며 `"반품 미반영(수기 대장 참조)"` 안내를 표시한다.

## 1. 핵심 규칙
1. **원출하 행 기준 (`AC-01`)**:
   - 모든 출하 집계와 판매전표 대사는 `ShipmentLine` 1행을 기준으로 한다.
   - ECOUNT 판매입력 엑셀을 여러 번 재다운로드해도 `ShipmentLine.qty` 출하 수량은 증가하지 않는다.
2. **고객 식별 (`R-1`, `AC-12`)**:
   - `ShipmentLine.customerCode`에 확정된 ECOUNT 거래처코드를 저장한다(출하보고 업로드 시 매칭 또는 엑셀 내보내기 확정 시 갱신).
   - 고객별 집계는 `customerCode` 기준으로 묶어, 이름 표기 차이(`"(주)노블스"` vs `"노블스"`)로 한 고객이 둘로 나뉘지 않게 한다.
3. **초과 반영 판정 (`R-4`, `AC-09`)**:
   - ECOUNT 판매전표 합계 수량 > 원출하 수량이면 `MATCHED`가 아니라 **`OVER_REFLECTED` (초과 차이)**로 판정하고 초과 수량(`erpQty - shippedQty`)을 표시한다.
4. **금액 대사 기준 (`R-6`)**:
   - 단가 × 수량 반올림(`Math.round`), 부가세(`12` 영세/면세 0원, `11` 과세 `Math.round(supply * 0.1)`) 규칙을 판매입력 엑셀 생성과 동일하게 적용하며 **허용 오차는 0원**이다.
   - 수량이 일치하더라도 공급가액·부가세·합계 중 1원 이상 차이가 나면 `AMOUNT_MISMATCH`로 판정한다.
5. **모듈 경계 (`R-7`, `AC-14`)**:
   - 판매전표 대사 규칙은 `src/modules/m7/ecount-recon/`이 소유한다.
   - `ecount-recon` 도메인(비-infra)은 `@prisma/client`/`pg`를 import하지 않는다.
   - 기존 출하/판정/계획 모듈(`release`, `planning-app`, `consumption`)은 `ecount-recon`을 import하지 않는다 (`dependency-cruiser` 규칙 고정).
   - 모든 `/api/m7/**` 핸들러는 `requireM7User` 세션을 필수로 확인한다 (`P1-6`).

## 2. 인수 기준 (범위 내)
- **AC-01**: 같은 출하 배치의 판매입력 엑셀을 3회 재다운로드해도 출하 조회·LOT별 출하량 수량은 변하지 않는다.
- **AC-02**: ECOUNT 판매현황 업로드 시 미반영(`UNREFLECTED`), 부분반영(`PARTIAL`), 일치(`MATCHED`), 금액불일치(`AMOUNT_MISMATCH`), ERP단독(`ERP_ONLY`)을 정확히 분류하고, 동일 파일 재업로드 시 중복 대사를 생성하지 않는다.
- **AC-08**: LOT별 출하량 집계에 `returnsExcludedNote: "반품 미반영(수기 대장 참조)"`가 표시된다.
- **AC-09**: 원출하 100 EA 대비 ECOUNT 판매전표 합계 120 EA → `OVER_REFLECTED`, 초과 차이 `+20 EA`.
- **AC-12**: 같은 `customerCode`를 가진 `"(주)노블스"` / `"노블스"` 출하 행 2건 → 고객별 집계 1건으로 합산.
- **AC-14**: `depcruise` 모듈 의존 위반 0건, `npm run verify` 전체 통과·건너뜀 0건.
