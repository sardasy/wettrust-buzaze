# Wettrust SCM 업무관리 시스템 — 단위 기능 명세서 (SCOR 기반)

- **작성 기준일**: 2026-12-21
- **대상 범위**: 현재 구현 완료된 전체 기능 (`commit 1f37a1f` 기준, API 45개 라우트 / 156개 모듈 / Vitest 119건 통과 · 실운영 검증 전)
- **물류 기준 흐름**: `부자재 업체 ──직납──▶ 뉴앤뉴(W-NN) / 다이아제약(W-DIA) ──생산──▶ 고객·수출 직출하` (`세종(W-SJ)`은 기존 재고 보관·이동 창고)
- **시스템 역할 원칙**: ECOUNT ERP(수량·금액 원본) / Wettrust SCM(생산 일정·납기·진행 상태·대사·파일 변환) / NAS(승인 문서 원본)

---

## 1단계: 업무 영역 분류 (SCOR 대분류)

| 대분류 코드 | SCOR 영역 | Wettrust SCM 담당 범위 | 소유 모듈 / 경계 (`depcruise` 0위반) |
|---|---|---|---|
| **PLN** | 계획 (Plan) | 고객 주문 접수·전환, 품목·거래처·BOM 기준정보, 현재고 스냅숏, MRP 소요량 네팅, 경영현황 | `src/modules/m7/bom/`, `src/modules/m7/mrp/`, `src/modules/m7/planning-app/` |
| **SRC** | 구매 (Source) | 부자재 발주(직접·엑셀·MRP 전환), 명세서·배분 원장, 마감확인서, 매입 마감 3자 대사 & ERP 기안 | `src/modules/procurement/`, `src/modules/statement/`, `src/modules/allocation/`, `src/modules/closing/` |
| **MAK** | 생산 (Make) | 생산발주 등록·확정·수량 조정, 생산 완료 등록·사급 차감, 제조소 입고·검사 품질 수신기록 | `src/modules/m7/production-order/`, `src/modules/m7/consumption/` |
| **DEL** | 판매·배송 (Deliver) | 세종→제조소 창고이동 지시·변환, 제조소 출하보고 등록·변환, 월말 재고대조(ECOUNT vs 제조소) | `src/modules/m7/planning-app/`, `src/app/api/m7/{transfers,shipments,stock}` |
| **RET** | 반품·예외 (Return) | 예외 입고(부족·불량·반품), 발주 잔량 종결, 매입 제외 사유 관리 | `src/modules/procurement/`, `src/modules/closing/` |
| **INT** | 외부 연동 (Interface) | ECOUNT ERP 업로드 엑셀 생성(4종), ECOUNT·홈택스 다운로드 파싱(3종) | `src/modules/ecount-adapter/` (양식 단독 소유) |
| **SYS** | 공통·인증 (System) | 서버 서명 `HttpOnly` 세션 로그인·로그아웃, 감사 추적 | `src/lib/m7-session.ts`, `src/app/api/m7/auth/session` |

---

## 2단계: 계층 구조 분해 (대분류 → 중분류 → 단위 기능)

```text
Wettrust SCM 업무관리 시스템
├─ [PLN] 계획 (Plan)
│  ├─ 기준정보 관리 (MST)    : 마스터 부트스트랩(001), 품목 조회/등록(002~003), 협력업체 조회/등록(004~005)
│  ├─ BOM 관리 (BOM)        : BOM 엑셀 업로드·검증(001), BOM 적용/승인(002), BOM 일괄 적용(003)
│  ├─ 고객 주문 접수 (ORD)   : 발주요청서 PDF 파싱(001), 고객 주문 등록(002), 고객 주문 조회(003),
│  │                          고객 주문 수정/취소(004), 생산발주 원스텝 전환(005)
│  ├─ 소요량 계획 (MRP)      : ECOUNT 현재고 업로드(001), MRP 네팅 실행(002), MRP 권고 발주 전환(003)
│  └─ 경영현황 (DSH)         : 통합 현황 요약 조회(001)
├─ [SRC] 구매 (Source)
│  ├─ 부자재 발주 (PO)       : 발주 조회(001), 발주 등록(002), 누적 발주 엑셀 자동치환 등록(003),
│  │                          주간 미납 발주 조회(004)
│  ├─ 명세서·배분 원장 (ALC) : 거래명세서 등록/조회(001~002), 배분 제안 조회(003), 배분 확정/거절(004),
│  │                          배분 결과 엑셀 역기입(005)
│  ├─ 마감확인서 (CNF)       : 마감확인서 조회(001), 마감확인서 생성·회신 확정(002)
│  └─ 매입 마감·기안 (CLS)   : 마감 회차 조회/생성(001~002), 마감 회차 상세 조회(003),
│                             내부 매입 명세 업로드(004), ECOUNT 구매현황 업로드(005),
│                             홈택스 세금계산서 업로드(006), 업체별 3자 대사 실행(007),
│                             기안용 부자재 리스트 엑셀 생성(008), ECOUNT 전자결재 기안자료 생성(009)
├─ [MAK] 생산 (Make)
│  ├─ 생산발주 관리 (PRD)    : 소요량 미리보기(001), 생산발주 등록(002), 생산발주 라인 확정(003),
│  │                          확정 생산발주 수량 조정(004)
│  ├─ 생산완료·사급차감 (CMP): 생산 완료 수량 등록·차감 전기(001), 차감 엑셀 원자적 내보내기(002),
│  │                          차감 반영 완료 확인(003)
│  └─ 품질 수신기록 (QA)     : 입고확인서·검사결과 조회(001), 입고확인서·검사결과 등록(002)
├─ [DEL] 판매·배송 (Deliver)
│  ├─ 창고이동 (TRN)         : 이동 권고·이력 조회(001), 창고이동 지시 생성(002), ECOUNT 창고이동 엑셀 출력(003)
│  ├─ 출하보고 변환 (SHP)    : 출하보고 목록 조회(001), 제조소 출하보고 업로드·분할누적(002),
│  │                          ECOUNT 판매입력 엑셀 출력(003)
│  └─ 월말 재고대조 (REC)    : 월말 재고대조 이력 조회(001), 제조소 월말 재고표 대조 실행(002)
├─ [RET] 반품·예외 (Return)
│  └─ 예외 입고·반품 (EXC)   : 예외 입고 목록 조회(001), 부족·불량·반품 예외 입고 등록(002)
└─ [SYS] 공통·인증 (System)
   └─ 세션 인증 (AUTH)       : 세션 상태 조회(001), 담당자 로그인(002), 로그아웃(003)
```

---

## 3단계: 단위 기능 상세 명세표

> **기능 ID 규칙**: `영역(3자)-모듈(2~4자)-일련번호(3자리)`  
> **현재 상태 공통**: 아래 명시된 전체 기능은 **구현 및 단위·DB 통합 테스트 통과(실운영 검증 전)** 상태입니다.

### 3-1. [PLN] 계획 (Plan)

| 기능 ID | 기능명 | 입력 | 처리 | 출력 | 예외 | 완료 기준 | 규칙 / API |
|---|---|---|---|---|---|---|---|
| `PLN-MST-001` | M7 기준정보 부트스트랩 | 관리자 실행 요청 | 제조소(세종 `W-SJ`/뉴앤뉴 `W-NN`/다이아 `W-DIA`), 공급규칙, 초기 품목 시드 upsert | 생성·갱신 건수 요약 | 비인증(`401`) | 재실행 시 중복 생성 없이 멱등 유지 | `BR-01`<br>`POST /api/m7/master/bootstrap` |
| `PLN-MST-002` | 품목 마스터 조회 | 검색어, 활성 여부 | 품목코드(`ecountCode`), 표준품명, 단위, 단가, 유·무상 조회 | 품목 목록 JSON | DB 오류(`500`) | 등록된 품목 목록 반환 | `GET /api/master/items` |
| `PLN-MST-003` | 품목 마스터 등록 | 품목코드, 품명, 규격, 단위, 단가, 유·무상 | 품목코드 중복 검사 후 저장 | 생성된 품목 객체 | 필수값 누락(`400`), 코드 중복(`409`) | 저장 후 목록에 즉시 조회됨 | `POST /api/master/items` |
| `PLN-MST-004` | 협력업체 마스터 조회 | 검색어 | 거래처명, 사업자번호, ECOUNT 코드, 과세유형, 청구기준 조회 | 업체 목록 JSON | DB 오류(`500`) | 등록된 업체 목록 반환 | `GET /api/master/vendors` |
| `PLN-MST-005` | 협력업체 마스터 등록 | 업체명, 사업자번호, 과세유형, 청구기준, 계좌 | 사업자번호 정규화·중복 검사 후 저장 | 생성된 업체 객체 | 사업자번호 중복(`409`), 형식 오류(`400`) | 저장 후 목록에 즉시 조회됨 | `POST /api/master/vendors` |
| `PLN-BOM-001` | BOM 엑셀 업로드·검증 | 표준 BOM `.xlsx`, 적용일, 전환방식(선택) | 파일 파싱·해시 계산·규칙 검증 → 구자재 잔량 존재 시 전환방식 확인(`409`), 정상 시 즉시 적용(기존 버전 `SUPERSEDED`) 및 감사 로그 기록 | 배치 결과(`APPLIED`/`REJECTED`), 오류 행 보고서 | 필수 열 누락, 미등록 품목, 동일 파일 재업로드(버전 미생성), 구자재 잔량 미확인(`409 BOM_TRANSITION_REQUIRED`) | 유효 파일은 즉시 `EFFECTIVE` 적용, 이전 버전 보존·잠금(`bom_line_lock`) | `BR-01, BR-09`<br>`POST /api/m7/bom/upload` |
| `PLN-BOM-002` | BOM 버전 승인·반려 | 버전 ID, 결정(`APPROVED`/`REJECTED`), 사유, 전환방식 | 구버전 승인 흐름 호환 및 전환방식 검증 후 상태 전이·감사 기록 | 갱신된 버전 상태 | 비인증(`401`), 구자재 잔량 미확인(`409`), 동시 수정 충돌(`409`) | 완제품당 `EFFECTIVE` 버전 최대 1건 유지(`bom_one_effective`) | `BR-01, BR-09`<br>`POST /api/m7/bom/versions/[id]/approve` |
| `PLN-BOM-003` | BOM 일괄 적용 | 기준일자 | 적용일 도래 `APPROVED` 버전을 `EFFECTIVE`로 일괄 전환 | 적용 건수 | 비인증(`401`) | 기존 `EFFECTIVE`는 `SUPERSEDED`로 전환 | `POST /api/m7/bom/activate` |
| `PLN-ORD-001` | 발주요청서 PDF 파싱 | 발주요청서 `.pdf` | `xCenter` 좌표 구간으로 열 매핑, 단위(`PCS`/`CT`/`EA`) 최우선 판별, 다중 페이지 합계 이후 계속 탐색 | 고객사, 주문번호, 납기, 품목 행(수량·단위·검토필요 플래그) | 비텍스트 PDF, 단위 불명확(`needsQtyReview=true`) | `PCS` 수량이 `EA`로 자동 대입되지 않음 | `BR-03`<br>`POST /api/m7/production-orders/parse-pdf` |
| `PLN-ORD-002` | 고객 주문 등록 | 주문번호, 고객사, 납기일, 품목 행(품번·EA·PCS·CT) | 동일 주문번호 중복 차단 후 `CustomerOrder`(`RECEIVED`) 및 라인 저장 | 생성된 고객 주문(`201`) | 주문번호 중복(`409`), 수량 ≤ 0(`400`), 검토 미확인 행 | 저장 후 고객 주문현황 목록에 조회됨 | `BR-03`<br>`POST /api/m7/customer-orders` |
| `PLN-ORD-003` | 고객 주문 조회 | 상태 필터(선택) | 고객 주문 및 품목 라인, 전환된 생산발주 연결 정보 조회 | 고객 주문 목록 | DB 오류(`500`) | 최신순으로 주문 및 상태(`RECEIVED`/`CONVERTED`/`CANCELLED`) 표시 | `GET /api/m7/customer-orders` |
| `PLN-ORD-004` | 고객 주문 수정·취소 | 주문 ID, 수정 항목 또는 취소 요청 | `RECEIVED` 상태 주문만 수정·취소 허용 | 갱신된 주문 | 이미 전환된 주문 수정 시도(`409`), 미존재(`404`) | 취소 시 `CANCELLED` 전이, 전환 버튼 비활성 | `PATCH/DELETE /api/m7/customer-orders/[id]` |
| `PLN-ORD-005` | 고객 주문 → 생산발주 원스텝 전환 | 주문 ID, 제조소, 납기일 | 단일 트랜잭션(행 잠금)으로 생산발주 생성 + BOM 스냅숏 확정 + MRP 실행 + 주문 `CONVERTED` 처리 | 생성된 생산발주, MRP 실행 결과(`201`) | 동시 전환 요청(`409 ALREADY_CONVERTED`), 적용 BOM 없음(`400`), 중간 실패 시 전량 롤백 | 부분 생성 0건, 동시 요청 시 1건만 성공 | `BR-01, BR-04`<br>`POST /api/m7/customer-orders/[id]/convert` |
| `PLN-MRP-001` | ECOUNT 현재고 업로드 | ECOUNT 창고별재고현황 `.xlsx`(가로 피벗/세로형), 기준시각 | 파이온텍·세종 R&D→`W-SJ`, 뉴앤뉴→`W-NN`, 다이아→`W-DIA` 매핑, 구버전·보류(`usable=false`) 구분 저장 | 스냅숏 ID, 적재 건수, 미매핑 목록 | 비인증(`401`), 헤더 미인식(`400`) | 스냅숏 기준시각 저장, 이후 MRP 기준 재고로 사용 | `BR-07`<br>`POST /api/m7/stock/import` |
| `PLN-MRP-002` | MRP 소요량 네팅 실행 | 실행 요청(인증 담당자) | 납기 오름차순 배정, 스냅숏 기준시각 이후 거래만 차감, `expectedDate ≤ needDate` 미입고 반영, `세종 가용재고 → 이동 권고 → 신규 발주 권고`(MOQ·포장단위 올림·로스율 반영), 기생성 이동지시(`openTransfers`) 차감 | MRP 실행 ID, 입력/결과 해시, 자재별 네팅 행(과잉 예정 포함) | 비인증(`401`), 현재고 스냅숏 없음(`400`) | 동일 입력 시 동일 해시 재현, 세종 재고 충족 시 신규 발주 0 | `BR-07, BR-08`<br>`POST /api/m7/mrp/run` |
| `PLN-MRP-003` | MRP 권고 → 부자재 발주 전환 | `mrpRunLineIds`, 선택 협력업체 | `SuggestionAdoption.mrpRunLineId` 고유 제약으로 중복 전환 차단, 납품처=해당 제조소로 부자재 발주 생성, 최근 업체 기억 및 감사 기록 | 생성된 발주서 및 ECOUNT 23열 다운로드 링크 | 이미 전환된 행(`409`), 최신 MRP 아님(`409`), 미검증 단위(`400`) | 동시 전환 시 1건만 성공, 납품처=제조소 | `BR-04, BR-07`<br>`POST /api/m7/mrp/adopt` |
| `PLN-DSH-001` | 통합 경영·M7 현황 조회 | 없음 | BOM·생산발주·최신 MRP·미전송 차감·최근 창고/제조소 현황 집계 | 통합 개요 JSON | DB 오류(`500`) | 경영현황 대시보드 및 사이드바 배지 카운트 표시 | `GET /api/m7/overview` |

---

### 3-2. [SRC] 구매 (Source)

| 기능 ID | 기능명 | 입력 | 처리 | 출력 | 예외 | 완료 기준 | 규칙 / API |
|---|---|---|---|---|---|---|---|
| `SRC-PO-001` | 부자재 발주 조회 | 기간·업체 필터(선택) | 발주 헤더, 품목 라인(납품처·사급여부·단가·잔량), 최근 배분/입고 현황 조회 | 발주 목록 JSON | DB 오류(`500`) | 발주 대장 테이블에 발주 건수·행수 표시 | `GET /api/procurement/orders` |
| `SRC-PO-002` | 부자재 발주 등록 | 발주번호, 업체, 발주일, 납기요청일, 품목 행(납품처·사급여부·수량·단가·과세) | 필수값 검증 후 발주서 및 라인 저장 | 생성된 발주서(`201`) | 발주번호 중복(`409`), 납품처/수량 누락(`400`) | 저장 후 발주 대장에 즉시 조회됨 | `BR-02`<br>`POST /api/procurement/orders` |
| `SRC-PO-003` | 누적 발주 엑셀 자동치환 등록 | 누적 부자재 발주 `.xlsx`, 기본 납품처 | 시트 헤더 자동 탐지(일자·업체·품목·수량), 업체·품목 매핑 및 미리보기/일괄 등록 | 등록 건수, 행수, 미매핑 경고 | 필수 헤더 누락(`400`), 빈 시트 | 업로드 후 발주 대장에 일괄 반영 | `POST /api/procurement/orders/import-excel` |
| `SRC-PO-004` | 주간 미납 발주 조회 | 기준일자(`referenceDate`) | 납기요청일+14일 경과 후 미회신·잔량 보유 발주 라인 추출 | 미납 목록 JSON | 날짜 형식 오류(`400`) | 14일 초과 미회신 발주 건수·목록 표시 | `GET /api/procurement/overdue` |
| `SRC-ALC-001` | 거래명세서 조회 | 마감월, 업체 필터 | 등록된 거래명세서 및 라인 목록 조회 | 명세서 목록 | DB 오류(`500`) | 명세서 목록 표시 | `GET /api/statements` |
| `SRC-ALC-002` | 거래명세서 등록 | 업체, 마감월, 명세서 라인(품명·수량·단위·단가·공급가액) | 거래명세서 저장 후 순수 매칭 함수로 발주 라인 후보·점수·단위환산·단가비교 산출 | 저장된 명세서 및 배분 제안 목록 | 필수값 누락(`400`) | N:M 배분 제안(`PROPOSED`) 자동 생성 | `BR-06`<br>`POST /api/statements` |
| `SRC-ALC-003` | 배분 원장 조회 | 마감월, 상태 필터 | 명세서↔발주 배분 기록(환산수량·단가일치·상태·근거) 조회 | 배분 원장 목록 | DB 오류(`500`) | 상태별 배분 목록 및 발주 잔량 표시 | `GET /api/allocations` |
| `SRC-ALC-004` | 배분 확정·거절 | 배분 ID, 결정(`CONFIRMED`/`REJECTED`), 잔량종결 여부 | 확정 시 발주 잔량 차감(단, 사급 미입고 잔량은 입고 기준 유지), 근거 감사 기록 | 갱신된 배분 상태 | 발주 잔량 초과(`400`), 이미 확정(`409`) | 확정된 배분만 마감 집계에 반영 | `BR-02, BR-06`<br>`POST /api/allocations` |
| `SRC-ALC-005` | 배분 결과 엑셀 역기입 | 원본 누적 발주 `.xlsx`, 마감월 | 확정된 배분 결과를 원본 엑셀 행에 마감월 태그·예외 사유로 역기입 | 역기입된 `.xlsx` 파일 | 원본 시트/행 매칭 실패(`400`) | 다운로드 파일에 마감 태그 정확히 기록 | `POST /api/allocations/writeback-excel` |
| `SRC-CNF-001` | 마감확인서 조회 | 마감월, 업체 필터 | 발행된 마감확인서(번호·버전 `-R1` 포함) 및 회신 수량 조회 | 확인서 목록 | DB 오류(`500`) | 확인서 번호 유일성 및 개정 이력 표시 | `GET /api/procurement/confirmations` |
| `SRC-CNF-002` | 마감확인서 생성·회신 확정 | 업체, 마감월, 회신 라인(수량·단가) | 확인서 번호 채번(발송 후 수정 시 `-R1` 개정본), 회신수량 > 잔량 및 미발주 품목 `WARNING` 검사 | 확인서 객체 및 경고 목록 | 중복 번호(`409`), 필수값 누락(`400`) | 회신 수량 기준 입고 확정 경로 반영 | `POST /api/procurement/confirmations` |
| `SRC-CLS-001` | 매입 마감 회차 조회 | 없음 | 월별 매입 마감 회차 및 업로드/대사 현황 카운트 조회 | 마감 회차 목록 | DB 오류(`500`) | 회차 드롭다운 및 상태 표시 | `GET /api/closing/periods` |
| `SRC-CLS-002` | 매입 마감 회차 생성 | 대상 월(`YYYY-MM`), 제목 | 신규 마감 회차(`DRAFT`) 생성 | 생성된 회차 | 동일 월 중복(`409`) | 회차 목록에 추가 | `POST /api/closing/periods` |
| `SRC-CLS-003` | 매입 마감 회차 상세 조회 | 회차 ID | 3자 대사 결과, 예외·알림 목록, 기안 리스트, 매입 제외 목록 조회 | 회차 상세 JSON | 미존재(`404`) | 탭별 건수 및 금액 합계 표시 | `GET /api/closing/periods/[id]` |
| `SRC-CLS-004` | 내부 매입 명세 업로드 | 회차 ID, 내부 매입 `.xlsx` | 헤더 검증, 유·무상(`PAID`/`FREE`) 구분, 증빙 원품명→표준품명 매핑, 제외 사유 감사 로그 기록 | 적재 행수, 유·무상 건수, 미매핑 건수 | 필수 열 누락(`400`), 미등록 원품명 경고 | 11월 기준 53행(유상 47·무상 6) 정확 적재 | `BR-10`<br>`POST /api/closing/periods/[id]/upload-internal` |
| `SRC-CLS-005` | ECOUNT 월 구매현황 업로드 | 회차 ID, ECOUNT 구매현황 `.xlsx` | ECOUNT 어댑터 파싱, 발주번호 매칭(반영 완료 확인·3일 초과 미확인 알림) | 적재 건수, 기준일시 | 양식 불일치(`400`) | ECOUNT 합계 카드 갱신 | `BR-05`<br>`POST /api/closing/periods/[id]/upload-ecount` |
| `SRC-CLS-006` | 홈택스 매입 세금계산서 업로드 | 회차 ID, 홈택스 `.xlsx` | 숫자 24자리 승인번호 정식 저장, 승인번호 중복 차단(`ERROR`), 귀속월 혼입(`ERROR`), 구 주소 감지(`INFO`) | 적재 건수, 경고/안내 목록 | 승인번호 중복 차단(`400`), 귀속월 불일치(`ERROR`) | 홈택스 합계 카드 갱신 및 예외 목록 반영 | `BR-10, BR-11`<br>`POST /api/closing/periods/[id]/upload-hometax` |
| `SRC-CLS-007` | 업체별 3자 대사 실행 | 회차 ID | 내부(유상) · ECOUNT · 홈택스 공급가액/부가세/합계 업체별 대조, 1원 차이(`AMOUNT_MISMATCH`)·누락·미매핑 예외 생성 | 업체별 대사 결과표, 일치/오류/안내 건수 | 기초 자료 미업로드(`400`) | 11월 10개 업체 `138,955,482원` 100% 일치 | `BR-10, BR-11`<br>`POST /api/closing/periods/[id]/reconcile` |
| `SRC-CLS-008` | 기안용 부자재 리스트 엑셀 생성 | 회차 ID | 무상(`FREE`) 제외 유상 행만 추출하여 기안용 `.xlsx` 생성 | 기안용 `.xlsx` 다운로드 | 대사 미실행(`400`) | 11월 무상 제외 47행·금액 기준 시트와 일치 | `BR-10`<br>`GET /api/closing/periods/[id]/export-draft` |
| `SRC-CLS-009` | ECOUNT 전자결재 기안자료 생성 | 회차 ID, 전월 참조기안번호, 지급예정일 | 제목·거래내역·업체별 특이사항·결제사항 본문(HTML/텍스트) 및 첨부 체크리스트 자동 생성(결재자·계좌번호 복사 제외) | 기안 본문·결제표 JSON | 대사 미실행(`400`) | ECOUNT 공통서식 복사·붙여넣기 즉시 가능 | `GET/POST /api/closing/periods/[id]/erp-draft` |

---

### 3-3. [MAK] 생산 (Make)

| 기능 ID | 기능명 | 입력 | 처리 | 출력 | 예외 | 완료 기준 | 규칙 / API |
|---|---|---|---|---|---|---|---|
| `MAK-PRD-001` | 생산발주 소요량 미리보기 | 완제품 품번, 발주수량(EA), 제조소 | 현재 `EFFECTIVE` BOM 기준 자재 소요량 사전 계산(DB 미저장) | 완제품·자재 소요량 목록 | 적용 BOM 없음(`400`) | 등록 전 자재 소요량 확인 가능 | `POST /api/m7/production-orders/preview` |
| `MAK-PRD-002` | 생산발주 등록 (원스텝/초안) | 발주번호, 제조소, 완제품 품번, 수량, 납기일, 즉시확정 여부 | `DRAFT` 생성 또는 단일 트랜잭션으로 `CONFIRMED` + `ACTIVE` 스냅숏 고정 + MRP 실행 | 생성된 생산발주·스냅숏·MRP 결과 | 비인증(`401`), 적용 BOM 없음(`400`), 수량 ≤ 0(`400`) | 확정 시 `RequirementSnapshot(ACTIVE)` 1건 보장 | `BR-01, BR-08`<br>`POST /api/m7/production-orders` |
| `MAK-PRD-003` | 생산발주 라인 확정 | 생산라인 ID | 현재 `EFFECTIVE` BOM·규칙 세트로 `ACTIVE` 스냅숏 고정 및 감사 기록 | 확정된 라인·스냅숏 | 비인증(`401`), 이미 확정(`409`), 적용 BOM 없음(`400`) | 확정 후 BOM 변경 시에도 기존 스냅숏 기준 소모량 유지 | `BR-08`<br>`POST /api/m7/production-lines/[id]/confirm` |
| `MAK-PRD-004` | 확정 생산발주 수량 조정 | 생산라인 ID, 변경 수량 | 확정 수량 증감 반영, 기존 스냅숏 `SUPERSEDED` → 신규 `ACTIVE` 스냅숏 생성, 감소 시 기발주 부자재 `과잉 예정` 판정 | 갱신된 라인·스냅숏 | 비인증(`401`), 완료수량 미만으로 축소(`400`) | 수량 감소 후 MRP 재실행 시 과잉 예정 배지 표시 | `BR-08`<br>`PATCH /api/m7/production-lines/[id]` |
| `MAK-CMP-001` | 생산 완료 등록·사급 차감 전기 | 생산라인 ID, 완료 수량(역분개 음수 허용), 완료일 | 누적 완료량 ≥ 0 검증(`completion_cumulative_nonneg`), 확정 스냅숏 기준 분할 소모량 차감 전기(`PENDING_EXPORT`) append-only 기록 | 완료 기록 및 차감 전기 목록 | 비인증(`401`), 누적 음수(`400`), 미확정 라인(`400`) | 분할 소모량 합 = `f(최종 누적)` 오차 0건 | `BR-08`<br>`POST /api/m7/production-lines/[id]/completions` |
| `MAK-CMP-002` | 사급 차감 엑셀 원자적 내보내기 | 내보내기 요청 | 트랜잭션 + `FOR UPDATE SKIP LOCKED`로 `PENDING_EXPORT` 전기를 단일 배치에만 배정 후 엑셀 생성 | 차감 엑셀 `.xlsx`, 배치 ID | 비인증(`401`), 대기 전기 0건(`404`) | 동시 요청 시 동일 전기가 두 파일에 중복 포함되지 않음 | `BR-04`<br>`POST /api/m7/deductions/export` |
| `MAK-CMP-003` | 차감 배치 ECOUNT 반영 확인 | 배치 ID | 내보낸 차감 배치를 `CONFIRMED`로 완료 처리 및 감사 기록 | 갱신된 배치 상태 | 비인증(`401`), 미존재(`404`) | 반영 완료 후 대기 카운트 감소 | `POST /api/m7/deductions/[id]/confirm` |
| `MAK-QA-001` | 제조소 입고·검사 수신기록 조회 | 기록 유형 필터(입고확인서/검사결과) | 제조소별 수신 이력 및 제조소 목록 조회 | 품질 수신기록 목록 | DB 오류(`500`) | 최신순 목록 표시 | `GET /api/m7/quality-records` |
| `MAK-QA-002` | 제조소 입고·검사 수신기록 등록 | 유형, 제조소, 수신일, 품목코드, LOT, 수량, 판정(`PASS`/`HOLD`/`FAIL`), 문서번호, 비고 | 입력 검증 후 수신 기록 및 담당자 감사 로그 저장 | 생성된 기록(`201`) | 비인증(`401`), 필수값 누락(`400`) | 저장 후 목록 및 LOT 추적에 즉시 반영 | `BR-01`<br>`POST /api/m7/quality-records` |

---

### 3-4. [DEL] 판매·배송 (Deliver)

| 기능 ID | 기능명 | 입력 | 처리 | 출력 | 예외 | 완료 기준 | 규칙 / API |
|---|---|---|---|---|---|---|---|
| `DEL-TRN-001` | 창고이동 권고·이력 조회 | 없음 | 최신 MRP 이동 권고(`transferSuggestedQty > 0`), 기생성 지시 이력, 제조소 목록 조회 | 이동 권고·이력 JSON | DB 오류(`500`) | 중복 생성 방지를 위해 기생성 권고 표시 | `GET /api/m7/transfers` |
| `DEL-TRN-002` | 세종→제조소 창고이동 지시 생성 | `mrpRunLineIds` 또는 수동 입력(제조소·품목·수량·일자) | 출발=`W-SJ`, 도착=대상 제조소 창고로 이동 지시 채번·저장(MRP 재실행 시 `openTransfers` 반영) | 생성된 창고이동 지시(`201`) | 비인증(`401`), 수량 ≤ 0(`400`), 기생성 권고 중복(`409`) | 생성 후 MRP 재실행 시 동일 이동 재권고 안 됨 | `BR-07`<br>`POST /api/m7/transfers` |
| `DEL-TRN-003` | ECOUNT 창고이동 엑셀 출력 | 창고이동 ID 목록 | `ecount-adapter`로 13열 ECOUNT `창고이동입력` `.xlsx` 생성, `exportedAt` 기록 | 13열 `.xlsx` 다운로드 | 비인증(`401`), 대상 0건(`400`) | 실제 ECOUNT 13열 헤더·순서 100% 일치 | `BR-05`<br>`POST /api/m7/transfers/export` |
| `DEL-SHP-001` | 출하보고 목록 조회 | 없음 | 업로드 배치별 출하 라인, 주문별 분할출하 누적 수량, 미매핑 건수 조회 | 출하보고 배치 목록 | DB 오류(`500`) | 분할출하 누적(`누적/발주`) 표시 | `GET /api/m7/shipments` |
| `DEL-SHP-002` | 제조소 출하보고 업로드 | 제조소, 출하보고 `.xlsx` | 엑셀 날짜(문자열·Date·시리얼) 파싱, 내용 기반 중복 키(`제조소+일자+주문+품목+LOT+수량`) 검증, 품목 매핑·분할출하 누적 계산 | 등록 배치·라인(`201`) | 비인증(`401`), 동일 내용 재업로드 차단(`409`), 미매핑 품목 경고 | 사본 재저장 파일도 중복 전표 차단, 50% 분할 누적 정확 | `BR-04`<br>`POST /api/m7/shipments` |
| `DEL-SHP-003` | ECOUNT 판매입력 엑셀 출력 | 출하 배치 ID | 미매핑 행 존재 시 차단, `Vendor` 거래처코드·과세유형 및 `Item.defaultUnitPrice`로 단가·공급가액·부가세 계산, 27열 `.xlsx` 생성 | 27열 `.xlsx` 다운로드 | 비인증(`401`), 미매핑 품목 존재(`400 UNMAPPED_ITEMS`) | 실제 ECOUNT 27열 양식(22열 적요·23열 비고·26열 UDI/LOT) 일치 | `BR-05`<br>`GET /api/m7/shipments/[id]/export` |
| `DEL-REC-001` | 월말 재고대조 이력 조회 | 없음 | 최근 ECOUNT vs 제조소 월말 재고대조 배치 및 품목별 차이 행 조회 | 재고대조 이력 JSON | DB 오류(`500`) | 제조소별 일치·차이 건수 표시 | `GET /api/m7/stock/monthly-recon` |
| `DEL-REC-002` | 제조소 월말 재고표 대조 실행 | 기준월, 제조소, 제조소 월말 재고표 `.xlsx` | 해당 제조소 창고(`W-NN`/`W-DIA`) 최신 ECOUNT 스냅숏과 품목별 1:1 대조, 과다/부족/미매핑 판정 | 대조 배치 및 차이 행 목록(`201`) | 비인증(`401`), 파일 형식 오류(`400`) | 동일 차이 수량 품목도 병합 없이 개별 행으로 분리 표시 | `POST /api/m7/stock/monthly-recon` |

---

### 3-5. [RET] 반품·예외 (Return) & [SYS] 공통·인증 (System)

| 기능 ID | 기능명 | 입력 | 처리 | 출력 | 예외 | 완료 기준 | 규칙 / API |
|---|---|---|---|---|---|---|---|
| `RET-EXC-001` | 예외 입고 목록 조회 | `onlyExceptions=true`, 업체/발주 필터 | 부족·불량·반품 예외 입고 및 제조소 연락 근거 목록 조회 | 예외 입고 목록 | DB 오류(`500`) | 예외 유형·사유·반품 차감 수량 표시 | `GET /api/procurement/receipts` |
| `RET-EXC-002` | 예외 입고(부족·불량·반품) 등록 | 발주 라인 ID, 입고/반품 수량, 예외 유형, 사유, 제조소 연락 근거 | 초과 입고 차단(`ERROR`), 반품 차감 및 사급 미입고 잔량(입고 기준) 갱신 | 생성된 입고/반품 기록(`201`) | 초과 입고(`400`), 사유 누락(`400`) | 반품 수량 차감 및 사유 감사 기록 보존 | `BR-02`<br>`POST /api/procurement/receipts` |
| `SYS-AUTH-001` | 세션 상태 조회 | 요청 쿠키(`m7_session`) | HMAC-SHA256 서명 및 만료(8시간) 검증 | 인증 여부, `userId`, `role`, 로그인 모드 | 변조/만료 쿠키 → `authenticated: false` | 클라이언트 위조 헤더(`x-m7-user-id`) 절대 무시 | `BR-01`<br>`GET /api/m7/auth/session` |
| `SYS-AUTH-002` | 담당자 로그인 | `userId`, `password` (운영 `M7_USERS` 환경변수) | `timingSafeEqual` 비밀번호 대조 후 서명된 `HttpOnly` 쿠키 발급 | `Set-Cookie: m7_session`, 사용자 정보 | 자격 증명 불일치(`401`), 운영 계정 미설정(`403`) | 로그인 후 보호된 모든 쓰기 API 정상 호출 | `BR-01`<br>`POST /api/m7/auth/session` |
| `SYS-AUTH-003` | 로그아웃 | 로그아웃 요청 | `m7_session` 쿠키 즉시 만료(`Max-Age=0`) | `ok: true` | 없음 | 로그아웃 후 운영 화면 로그인 게이트로 복귀 | `DELETE /api/m7/auth/session` |

---

## 4단계: 상태 전이표 · 비즈니스 규칙 · 제외 범위

### 4-1. 주요 엔티티 상태 전이표

| 대상 | 상태 전이 흐름 | 제약 / 불변 조건 |
|---|---|---|
| **BOM 버전 (`BomVersion`)** | `DRAFT` → (`APPROVED`) → `EFFECTIVE` → `SUPERSEDED` (또는 `REJECTED`) | 완제품당 `EFFECTIVE` 최대 1건(`bom_one_effective`), 승인 후 `BomLine` 수정·삭제 DB 트리거 차단(`bom_line_lock`) |
| **고객 주문 (`CustomerOrder`)** | `RECEIVED` → `CONVERTED` (또는 `CANCELLED`) | `CONVERTED` 이후 수정·재전환 차단(`409 ALREADY_CONVERTED`) |
| **생산발주 라인 (`ProductionOrderLine`)** | `DRAFT` → `CONFIRMED` → `IN_PRODUCTION` → `COMPLETED` | 확정 시 `RequirementSnapshot(ACTIVE)` 정확히 1건 필수(`prod_line_requires_snapshot`, `snapshot_one_active`) |
| **사급 차감 전기 (`ConsumptionPosting`)** | `PENDING_EXPORT` → `EXPORTED` → `CONFIRMED` | append-only 트리거(`posting_append_only`), 동시 내보내기 시 `FOR UPDATE SKIP LOCKED`로 단일 배치 배정 |
| **배분 원장 (`StatementAllocation`)** | `PROPOSED` → `CONFIRMED` 또는 `REJECTED` | 확정된 배분 합계만 매입 마감에 반영, 감사 근거 필수 |
| **창고이동 (`WarehouseTransfer`)** | `CREATED` → `EXPORTED` → `COMPLETED` | 미완료 이동은 MRP `openTransfers`로 차감되어 중복 권고 차단 |
| **매입 마감 회차 (`ClosingPeriod`)** | `DRAFT` → `RECONCILED` → `CLOSED` | 3자 대사 후 기안용 엑셀·ERP 기안자료 생성 |

### 4-2. 핵심 비즈니스 규칙 (Business Rules)

| 규칙 ID | 규칙 내용 | 연결 기능 |
|---|---|---|
| **BR-01** | **단일 담당자 흐름 + 서버 서명 세션 인증 + 감사 추적**: 작성자/승인자 역할 전환 없이 담당자가 수행하되 모든 변경에 `createdBy`/`decidedBy`/`adoptedBy` 기록. `m7_session` 쿠키 또는 서버 SSO 비밀키만 인정(`x-m7-user-id` 금지). | 전 쓰기 기능, `SYS-AUTH-001~002` |
| **BR-02** | **사급 미입고 잔량 기준**: 거래명세서 배분 수량이 아니라 입고 확인 수량(`Receipt`)으로 차감. 초과 입고 차단(`ERROR`), 반품 차감 사유 필수. | `SRC-PO-002`, `SRC-ALC-004`, `RET-EXC-002` |
| **BR-03** | **PDF 파싱 단위 안전성**: `xCenter` 좌표 열 매핑, 명시 단위(`PCS`/`CT`/`EA`) 최우선 판별(`PCS`→`EA` 자동 대입 금지), 다중 페이지 합계 조기 종료 금지. | `PLN-ORD-001`, `PLN-ORD-002` |
| **BR-04** | **동시성·이중 처리 차단**: PostgreSQL 트랜잭션 + `FOR UPDATE SKIP LOCKED` / 고유 제약(`SuggestionAdoption.mrpRunLineId`, 내용 기반 출하 중복 키)으로 중복 생성 원천 차단. | `PLN-ORD-005`, `PLN-MRP-003`, `MAK-CMP-002`, `DEL-SHP-002` |
| **BR-05** | **ECOUNT 양식 단독 소유 & 모듈 경계**: ECOUNT 업로드 양식은 `src/modules/ecount-adapter/`만 소유, `depcruise` 위반 0건 유지. | `SRC-CLS-005`, `DEL-TRN-003`, `DEL-SHP-003`, `INT-*` |
| **BR-06** | **배분 원장 N:M 매칭**: 발주↔명세서 N:M 매칭, 단위 환산, 거래처별 청구기준(납품/사용량/재청구), 발주 단가 비교. | `SRC-ALC-002`, `SRC-ALC-004` |
| **BR-07** | **직납 물류 & 세종 재고 우선 배정**: `세종 가용재고(구버전·보류 제외) → 이동 권고 → 신규 발주 권고(납품처=제조소)`. 기생성 이동(`openTransfers`)은 재권고 제외. | `PLN-MRP-001~003`, `DEL-TRN-002` |
| **BR-08** | **MRP 7대 정확성 불변식**: 납기 우선 배정, 스냅숏 기준시각 이전 이중 차감 금지, `expectedDate ≤ needDate` 미입고만 가용 반영, MOQ·포장단위 올림·로스율 반영, 수량 감소 시 `과잉 예정` 표시, 분할 소모량 합 = 최종 누적. | `PLN-MRP-002`, `MAK-PRD-002~004`, `MAK-CMP-001` |
| **BR-09** | **BOM 전환 구자재 보호**: BOM 변경 적용 시 구자재 잔량이 남아 있으면 전환 방식(구자재 소진 후 전환 / 즉시 전환)을 선택해야 적용 허용. | `PLN-BOM-001`, `PLN-BOM-002` |
| **BR-10** | **유·무상 구분 및 기안 일치**: 유상(`PAID`)/무상(`FREE`) 구분, 기안 부자재 리스트는 무상 제외 유상 행·금액이 기준 시트와 정확히 일치. | `SRC-CLS-004`, `SRC-CLS-007`, `SRC-CLS-008` |
| **BR-11** | **세금계산서 검증 등급**: 승인번호 중복·귀속월 혼입은 `ERROR`(차단), 홈택스 미등재 승인번호는 `WARNING`, 구 주소 감지는 `INFO`(차단 없음). | `SRC-CLS-006`, `SRC-CLS-007` |

### 4-3. 제외 범위 (Out of Scope / 추후 단계)

| 구분 | 항목 | 사유 / 현황 |
|---|---|---|
| **폐기** | 파이온텍 3PL 입고변환 · 3PL 일일대조 | 파이온텍 계약 해지에 따라 폐기 (세종 창고이동·제조소 월말 재고대조로 대체 완료) |
| **미구현 (예정)** | `영업관리 > 매출보고`, `수출관리 > 인보이스 / 패킹리스트`, `문서검색(NAS 연동)` | 메뉴 플레이스홀더만 배치, 다음 단계 개발 대상 |
| **미구현 (보안 범위)** | 외부 협력사/제조소 직접 로그인 포털 | 현재 사내 SCM 담당자 전용(단일 권한). 외부 개방 시 `VENDOR` 역할·`vendorId` 테넌트 격리·음성 테스트 선행 필수 |
| **ERP 자동 연동** | ECOUNT Open API 실시간 전표 송수신 | ECOUNT 웹자료올리기 엑셀 파일 기반으로 운영 (수량·금액 원본은 ECOUNT 유지) |

---

## 5단계: 외부 시스템 연동 인터페이스 명세 (`INT`)

| 인터페이스 ID | 방향 | 대상 시스템 | 양식 / 파일 형식 | 핵심 입출력 필드 및 검증 규칙 | 구현 파일 |
|---|---|---|---|---|---|
| `INT-EC-001` | 출력 (Export) | ECOUNT ERP | **발주서입력 23열** (`.xlsx`) | `PACK`(소수 6자리), 단가·공급가액·부가세 정수 직접 계산, 거래유형 과세 `21`, K열 참조=발주번호, T열 적요=`발주번호-라인`, 코드 누락 시 차단 | `src/modules/ecount-adapter/` (`GET /api/procurement/ecount-export`) |
| `INT-EC-002` | 출력 (Export) | ECOUNT ERP | **구매입력 22열** (`.xlsx`) | `PACK`·단가·공급가액·부가세 직접 계산(소수 단가 반올림+적요 원단가), S열 적요=`발주번호-라인/입고번호`, 길이 제한(적요 200자·순번 4자·창고 5자·`YYYYMMDD`) | `src/modules/ecount-adapter/` (`GET /api/procurement/ecount-export`) |
| `INT-EC-003` | 출력 (Export) | ECOUNT ERP | **창고이동입력 13열** (`.xlsx`) | `일자(YYYYMMDD)`, `순번`, `보내는창고(W-SJ)`, `받는창고(W-NN/W-DIA)`, `품목코드`, `품목명`, `EA(소수 6자리)`, `적요(TR번호)`, `생산전표생성(N)` | `src/modules/ecount-adapter/writers/warehouse-transfer-writer.ts` |
| `INT-EC-004` | 출력 (Export) | ECOUNT ERP | **판매입력 27열** (`.xlsx`) | `일자-No.(YYYYMMDD)`, `거래처(코드)`, `거래처명`, `출하창고`, `거래유형(11/12)`, `품목코드`, `PACK`, `단가`, `공급가액`, `부가세`(직접 계산), 22열 `금액합계`(원본 적요 200자), 23열 `비고`(적요1 100자), 26열 `UDI코드`(LOT) | `src/modules/ecount-adapter/writers/sales-shipment-writer.ts` |
| `INT-EC-005` | 입력 (Import) | ECOUNT ERP | **창고별재고현황** (`.xlsx`) | 가로 피벗 창고 열(`파이온텍(3PL)`+`세종 R&D센터`→`W-SJ`, `뉴앤뉴`→`W-NN`, `다이아제약`→`W-DIA`) 자동 파싱 | `src/modules/m7/consumption/stock-import.ts` |
| `INT-EC-006` | 입력 (Import) | ECOUNT ERP | **월 구매현황** (`.xlsx`) | 매입 3자 대사 및 발주번호 반영 확인(3일 초과 미확인 알림) | `src/modules/ecount-adapter/readers/` |
| `INT-HT-001` | 입력 (Import) | 국세청 홈택스 | **매입 전자세금계산서** (`.xlsx`) | 숫자 24자리 승인번호 정식 저장, 공급자 사업자번호·작성일자·공급가액·세액 파싱, 중복·귀속월 오류 차단 | `src/app/api/closing/periods/[id]/upload-hometax/route.ts` |
