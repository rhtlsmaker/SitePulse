# SitePulse

로컬 환경에서 동작하는 **다중 사이트 실시간 URL 모니터링 · 순차 라이브 화면 월보드 · SQLite 장애 로그 관제** 전용 도구입니다.  
모든 누적 점검 로그, HTML 스냅샷, 실제 브라우저 렌더링 스크린샷은 외부 서버 전송 없이 이 PC의 **SQLite DB(`site-pulse.db`)**에만 저장됩니다.

> 자세한 화면별 안내는 [사용자 가이드 (docs/GUIDE.md)](./docs/GUIDE.md)를 참고하세요.  
> 모든 설정의 기본값·환경 변수는 [설정 레퍼런스 (docs/CONFIGURATION.md)](./docs/CONFIGURATION.md)에 정리되어 있습니다.

---

## 주요 기능

### 1. URL 모니터링 (실시간 다중 사이트 관제)
- **URL 목록 (리스트 뷰 / 카드 뷰)**:
  - 상태코드 배지(`200`, `4xx`, `5xx`, `ERR`), 사이트 이름/클릭 가능한 URL, 소형 실제 화면 미리보기(`124×70`), **행별 실시간 응답시간 Area 그래프**를 한눈에 확인합니다.
  - 상단 검색 바·사이드바 상태 필터(`전체`, `정상`, `요청 오류`, `서버 오류`, `접속 불가`), 정렬(`이름`, `상태코드`, `응답시간`), JSON 일괄 가져오기/내보내기를 지원합니다.
- **장애 구간 색상 구분**:
  - 정상(`2xx` 초록 / `3xx` 청록), 요청 오류(`4xx` 주황), 서버 오류·접속 불가(`5xx`·`ERR` 빨강)로 그래프·배지·행·카드·오버레이 색상을 통일했습니다.
  - 응답 그래프에 접속 불가 구간이 생기면 **빨간 배경 밴드 + 빨간 세로선**으로 즉시 식별됩니다.
- **그래프 클릭 → SQLite DB 누적 점검 로그 조회**:
  - 기간 프리셋(`최근 1시간`, `오늘`, `24시간`, `7일`, `전체`), 정확한 시작/종료 날짜·시간 필터, 상태 필터(`접속 불가(DOWN)` 등), 최근 장애 시각 요약, **CSV 내보내기**를 지원합니다.
- **점검 주기 일괄 설정 & 영구 저장 (`monitors.json`)**:
  - 등록된 사이트는 `site-pulse.db`와 프로젝트 루트의 `monitors.json`에 양방향 동기화됩니다([monitors.example.json](./monitors.example.json) 참고).
- **성능 · 사이트별 가용성 분석**:
  - URL별 탭 전환 + 상태별 색상 세로 막대그래프(평균선 · 최근/평균/최소/P95/최대 ms) + 전체 URL 평균 응답 비교 바 + 가동률 순 사이트 리스트.

### 2. 라이브 화면 (순차 자동 전환 월보드)
- 상단 메뉴의 **`라이브 화면`** 또는 **`월보드 새 창 ↗` (`?view=live&standalone=1`)**로 사이드바 없이 라이브 월보드만 별도 창/모니터에 띄울 수 있습니다.
- **실제 브라우저 렌더링 캡처 (`Real Render`)**:
  - Windows의 Microsoft Edge / Chrome 헤드리스 모드로 리다이렉트·SPA·CSS 로딩까지 완료된 최종 화면(`1280×720`)을 캡처해 SQLite에 저장하므로 `X-Frame-Options`가 걸린 사이트도 실제 화면이 표시됩니다.
- **순차 자동 전환 & 반투명 HUD 오버레이**:
  - `3초 / 5초 / 8초 / 15초 / 30초` 간격 자동 순환, **`전체 N개 모아보기`** 갤러리 뷰, **`⛶ 전체 화면`(Fullscreen)** 모드를 지원합니다.

---

## 빠른 실행 (Windows)

### 요구 사항
- **Node.js 22.5+** (내장 `node:sqlite` 사용 — 별도 C++ 빌드 도구 불필요)
- **Microsoft Edge 또는 Google Chrome** (실제 사이트 화면 캡처용, Windows 기본 Edge 자동 감지)

### 실행
1. **무설치 포터블 버전 (권장 · 업무망/폐쇄망)**:
   - [GitHub Releases](https://github.com/rhtlsmaker/SitePulse/releases/latest)에서 **`SitePulse-Portable-win-x64.zip`**을 내려받아 압축을 풀고 **`SitePulse.bat`**을 더블클릭하면 Node.js 설치나 외부 다운로드 없이 바로 실행됩니다.
2. **소스에서 직접 실행**:
   - 폴더 안의 **`SitePulse.bat`**을 더블클릭합니다. 최초 실행 시 `npm install`과 `npm run build:all`을 자동 처리한 뒤 `http://127.0.0.1:4174` 대시보드를 엽니다.
3. **직접 포터블 패키지 생성 (`npm run build:portable`)**:
   - `release/SitePulse-Portable/` 폴더가 생성되며 OpenJS 공식 디지털 서명 `node.exe`와 단일 번들 JS(`sitepulse.mjs`)만 포함됩니다.

---

## CLI 명령어

```powershell
# 모니터링 웹 UI & 라이브 월보드 실행 (기본 포트 4174)
node dist/cli.js ui --open

# 등록된 모니터링 대상 및 최신 상태 조회
node dist/cli.js list

# 등록된 모든 대상 즉시 1회 점검
node dist/cli.js check
```

---

## 개발 및 테스트

```powershell
npm run typecheck      # 백엔드 TypeScript 검사
npm run typecheck:web  # 프론트엔드 TypeScript 검사
npm run build:all      # 백엔드(tsc) + 웹 GUI(vite build)
npm test               # 전체 단위·통합·UI 테스트 (Vitest)
```

---

## 성능 및 부하 조절

```powershell
$env:SITE_PULSE_SCREENSHOT_INTERVAL_MS = "600000"  # 10분
$env:SITE_PULSE_SCREENSHOT_CONCURRENCY = "1"
$env:SITE_PULSE_DISABLE_SCREENSHOTS = "1"          # 화면 캡처 완전 비활성화
$env:SITE_PULSE_MONITOR_CONCURRENCY = "2"
```

---

## 보안 설계
- **로컬 바인딩 기본값**: 웹 서버는 `127.0.0.1:4174`에만 바인딩되며 `Origin` 검증으로 CSRF 요청을 차단합니다.
- **SSRF 방어**: 기본적으로 `localhost` 및 사설 IP 대역 접근을 차단하며, 대상별 `allowPrivateHosts`를 명시적으로 켠 경우에만 허용합니다.
- **SSL/TLS 인증서 오류 무시 접속**: 자체 서명(Self-signed)·만료·사내 CA·도메인 불일치 HTTPS 사이트도 HTTP 점검과 헤드리스 브라우저 화면 캡처(`--ignore-certificate-errors`) 모두 차단 없이 접속·모니터링합니다.
- **안전한 미리보기 & 이스케이프**: HTML 스냅샷은 `sandbox=""` 및 엄격한 CSP 헤더로 격리됩니다.
