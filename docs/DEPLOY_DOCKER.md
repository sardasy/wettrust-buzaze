# Wettrust SCM — Docker 배포 및 운영 가이드

사내 공용 PC 또는 Synology/QNAP NAS에서 **Wettrust 업무관리 시스템(Next.js + PostgreSQL 16)**을 Docker Compose로 배포·운영하는 방법입니다.

---

## 1. 사전 준비
- **Docker Desktop**(Windows/macOS) 또는 **Docker Engine + Compose Plugin**(Linux/NAS) 설치 및 실행
- 저장소 클론 또는 최신 코드 반영:
  ```powershell
  git pull origin main
  ```

---

## 2. 환경 변수 파일(`.env.docker`) 생성
`.env.docker.example`을 복사해 `.env.docker`를 만들고 비밀번호·세션 시크릿·담당자 계정을 설정합니다. (`.env.docker`는 `.gitignore`에 의해 Git에 올라가지 않습니다.)

```powershell
Copy-Item .env.docker.example .env.docker
```

주요 항목:
- `POSTGRES_PASSWORD`: DB 비밀번호 변경
- `M7_SESSION_SECRET`: 32자 이상 임의 문자열 (세션 쿠키 서명키)
- `M7_USERS`: 개인 MASTER 계정 한 개 (`아이디:비밀번호:MASTER`). 기존 복수 계정 설정을 교체하고 재로그인한다. SSO 사용 시 프록시 사용자 ID도 동일해야 한다.
- `M7_COOKIE_SECURE`: 사내 HTTP(`http://192.168.x.x:3000`) 접속은 `false`, HTTPS 도메인 적용 시 `true`

---

## 3. 빌드 및 실행
```powershell
docker compose --env-file .env.docker up -d --build
```
- 최초 기동 시 자동으로 `prisma db push` 및 M7 PostgreSQL 트리거/제약(`apply-m7-constraints.ts`)이 적용됩니다.
- 상태 확인:
  ```powershell
  docker compose --env-file .env.docker ps
  docker compose --env-file .env.docker logs -f app
  ```
- 접속 주소:
  - 설치 PC: `http://localhost:3000`
  - 사내 다른 PC: `http://<설치PC_사내IP>:3000` (Windows 방화벽에서 TCP 3000 인바운드 허용 필요)

---

## 4. 최초 데이터 세팅 순서 (실운영 시작 전 1회)
1. 브라우저에서 `M7_USERS` 계정으로 로그인
2. `생산관리 > 생산발주현황 > BOM 업로드`에서 국내/수출 BOM 엑셀 업로드 및 적용
3. `구매관리 > 사급재고 대조`에서 최신 ECOUNT `창고별재고현황` 업로드
4. 이후 일상 업무: `영업관리 > 주문현황` → 생산발주 확정 & MRP → 창고이동/부자재발주/출하보고 변환

---

## 5. 업데이트 및 DB 백업

### 코드 업데이트
```powershell
git pull origin main
docker compose --env-file .env.docker up -d --build
```

### PostgreSQL 일일 백업 (`pg_dump`)
```powershell
$date = Get-Date -Format "yyyyMMdd"
docker exec wettrust-scm-db pg_dump -U wettrust wettrust_buzaze > "backup_wettrust_$date.sql"
```

### 백업 복원
```powershell
Get-Content backup_wettrust_20261218.sql | docker exec -i wettrust-scm-db psql -U wettrust -d wettrust_buzaze
```
