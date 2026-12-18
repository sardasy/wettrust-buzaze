---
description: Wettrust SCM 업무관리 시스템 도메인 규칙, 아키텍처 경계 및 검증 기준
---

# Wettrust 업무관리 시스템 — 프로젝트 규칙 (AGENTS.md)

이 문서는 모든 개발·리뷰·테스트 작업에서 항상 준수해야 하는 Wettrust SCM 도메인 원칙과 엔지니어링 기준입니다.

## 1. 시스템 역할 및 물류 흐름
- **실물 흐름**: `부자재 업체 ──직납──▶ 뉴앤뉴 / 다이아제약 ──생산──▶ 고객·수출 직출하`
  - **파이온텍(3PL) 계약 해지**: 3PL 입고변환·3PL 일일대조 기능은 폐기한다.
  - **세종 창고 (`W-SJ`)**: 파이온텍에서 이관한 기존 재고 보관 창고(당분간 생산 없음). 부족 시 제조소로 창고이동하며 구버전·보류 재고는 이동 권고에서 제외한다.
  - **ECOUNT 창고 3곳**: `세종 (W-SJ)` / `뉴앤뉴 (W-NN)` / `다이아제약 (W-DIA)`
- **시스템별 원본 원칙**
  - **ECOUNT ERP**: 품목, 발주, 구매, 재고, 생산, 원가, 매출, 회계의 수량·금액 원본
  - **Wettrust SCM 화면 (본 앱)**: 생산 일정, 납기, 진행 상태, 대사·예외, 파일 변환
  - **NAS**: 계약서, 제품공급기준서, 디자인, 인증서, 품질문서

## 2. 핵심 도메인 불변 규칙 (절대 위반 금지)
1. **단일 담당자 흐름 + 감사 추적 (M7)**
   - 작성자/승인자 역할 전환 없이 로그인한 담당자가 BOM 적용·생산발주 확정·MRP·발주 전환을 수행하되, 모든 변경은 감사 로그(`createdBy`, `decidedBy`, `adoptedBy`)에 기록한다.
   - 인증은 **서버 서명 `HttpOnly` 세션 쿠키(`m7_session`)** 또는 서버 설정 SSO 비밀키만 인정한다. 클라이언트 헤더(`x-m7-user-id`)는 절대 신뢰하지 않는다.
2. **사급 미입고 잔량 기준**
   - 사급 미입고 잔량은 거래명세서 배분 수량이 아니라 **입고 확인 수량(Receipt)**으로 차감한다.
3. **PDF / 엑셀 파싱 단위 안전성**
   - 발주요청서 PDF 표는 배열 인덱스가 아니라 **텍스트 `xCenter` 좌표 구간**으로 열을 매핑한다(빈 셀 열 밀림 방지).
   - 헤더 판별 시 명시 단위(`PCS`, `CT`, `EA`)를 최우선 판별한다. **`PCS`(낱개) 또는 단위 미표기 수량을 절대 `EA`(단상자) 발주수량으로 자동 대입하지 않는다.**
   - 다중 페이지 PDF의 페이지별 `합계`/`소계`에서 탐색을 조기 종료하지 않는다.
4. **동시성·이중 처리 방지**
   - 차감 엑셀 내보내기와 MRP 발주 전환은 PostgreSQL 트랜잭션 + 행 잠금(`FOR UPDATE SKIP LOCKED`) 또는 고유 제약(`SuggestionAdoption.mrpRunLineId`)으로 중복 생성을 원천 차단한다.
5. **ECOUNT 업로드 양식 및 모듈 경계**
   - ECOUNT 업로드 양식(발주서 23열 / 구매입력 22열)은 `src/modules/ecount-adapter/`만 소유한다.
   - `src/modules/m7/(?!.*/infra/)`는 `@prisma/client` 또는 `pg`를 import하지 않는다.
   - `BomRepository`는 `src/modules/m7/bom/` 외부에서 참조하지 않는다(FF-01).
   - `src/modules/m7/production-order/`는 다른 모듈을 import하지 않는다(FF-20).
   - `npm run check:deps` (`dependency-cruiser`)는 항상 **위반 0건**을 유지한다.
6. **매입 마감 & 유·무상 규칙**
   - 유상(`PAID`) / 무상(`FREE`)을 구분하며, 기안용 부자재 리스트는 무상 제외 행·금액이 기준 시트와 정확히 일치해야 한다.
   - 승인번호 중복은 차단하고, 구 주소 감지는 `INFO` 등급(차단 없음)으로 처리한다.

## 3. 스펙 기반 개발 방식 (Spec-First)
- 새 기능은 `docs/specs/<기능명>.md` ([_template.md](docs/specs/_template.md)) 기준으로 진행한다.
- 구현 전 **완료 기준(Fitness Test)과 실패 케이스 테스트**를 `tests/`에 먼저 작성하고 통과시킨다.
- UI 변경 시 오류가 발생한 버튼/카드 바로 아래에 인라인 알림을 표시한다(상단 토스트만 띄워 스크롤 밖에서 안 보이는 UX 금지).

## 4. 개발 환경 및 검증 체크리스트 (Windows PowerShell 5.1)
- 셸 명령어 연결에 `&&`, `||`를 쓰지 않고 `;`와 `$LASTEXITCODE`를 사용한다.
- 로컬 DB: `postgresql://postgres:postgres@localhost:5433/wettrust_buzaze` (`npm run db:start`)
- 스키마 변경 시 순서:
  1. 실행 중인 `next dev` 중지 (Windows Prisma DLL 잠금 방지)
  2. `npx prisma db push --skip-generate` → `npx prisma generate` → `npx tsx scripts/apply-m7-constraints.ts`
- PR / 커밋 전 필수 통과 명령:
  - `npm run verify` (`tsc --noEmit` + `depcruise` + 전체 Vitest 통과)
  - 주요 API/의존성 변경 시 `npm run build` 통과 확인
