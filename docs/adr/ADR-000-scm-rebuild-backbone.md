# ADR-000: buzaze를 새 WETTRUST SCM의 뼈대로 삼는다

- 상태: 채택
- 날짜: 2026-12-16

## 맥락

- 11/26부터 12/11까지 `wettrust one`, `wettrust one mail`, `wettrust scm`을 차례로 만들었지만, 그사이 전제가 바뀌었다.
  - ECOUNT Open API는 현재 사용할 수 없다 (추후 사용 가능 예정). 연동은 엑셀 업로드/다운로드로 하고, 재고 갱신은 하루 1회면 충분하다.
  - 생산처가 바뀌고 있다: CIT 물량은 세종 자체공장으로 옮기는 중이고, 앞으로 위탁생산은 뉴앤뉴·다이아제약이 맡는다.
  - 12/11에 B안(SCM 일원화, 그룹웨어 폐지)으로 결정했다.
  - 위탁생산 프로세스는 CGMP를 따라야 한다.
- 12/13에 SCM을 처음부터 다시 짓되, 업무를 슬라이스로 나눠 한 슬라이스씩 검증하며 진행하기로 했다.
- 12/16에 시작한 buzaze(부자재 소싱·매입 마감)는 이 방식으로 슬라이스 1·2의 fitness test를 통과했다.

## 결정

- **`wettrust buzaze`를 새 SCM의 코드베이스로 삼는다.** 이후 슬라이스는 모두 이 저장소 안에 `src/modules/<도메인>`으로 추가한다.
- 기존 `wettrust scm`, `wettrust one`, `wettrust one mail`은 **참고 자료로만** 쓴다. 코드를 통째로 옮기지 않고, 필요한 규칙이나 함수만 슬라이스 단위로 다시 가져와 이 저장소의 테스트로 검증한다.
- 스택: Next.js 15 + Prisma + PostgreSQL (로컬은 embedded-postgres). NestJS 모노레포 구조는 채택하지 않는다.
- ECOUNT 연동은 `modules/ecount-adapter`의 엑셀 reader/writer로만 한다. API 연동이 가능해지면 같은 인터페이스 뒤에 provider를 추가한다.

## 현재 슬라이스

| 슬라이스 | 범위 | 모듈 | 검증 |
|---|---|---|---|
| 1 | 부자재 매입 마감 대사 (홈택스·내부 자료·ECOUNT 대조, 마감 초안 엑셀) | `closing`, `hometax`, `master`, `ecount-adapter/readers` | `fitness-nov2026`, `slice1-failure` |
| 2 | 부자재 발주, 마감확인서 회신, 예외 입고, 기한 초과 미회신, ECOUNT 업로드 엑셀 | `procurement`, `ecount-adapter/writers` | `fitness-slice2`, `fitness-slice2-ecount-upload` |

## 다음 슬라이스 후보 (미결정 — 특성·경계·fitness function을 먼저 쓰고 고른다)

- 부자재 입고 확인 (현업이 지금은 입고를 따로 확인하지 않음)
- 완제품 위탁 생산발주 (뉴앤뉴·다이아제약, 턴키/사급은 계약별, CGMP)
- 재고: ECOUNT 일 1회 엑셀 기준 대사, 발주별 재고 귀속
- 출하·수출 (부킹, 수출서류, 바이어별 결제 조건)
- 외부 협력사 포털 / W.AI 읽기 전용 API

## 결과

- 좋은 점: 진행 중인 코드베이스가 하나라서 "지금 어디에 무엇을 만들어야 하나"가 분명해진다.
- 대가: 기존 프로젝트에 들인 구현을 그대로 쓰지는 못한다. 다시 쓸 만한 부분은 각 폴더의 `STATUS.md`에 적어 둔다.
