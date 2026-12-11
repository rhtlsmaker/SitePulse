# SitePulse 설정 레퍼런스

이 문서는 **SitePulse**에서 사용자가 변경할 수 있는 모든 설정(`monitors.json`, 환경 변수, CLI 옵션, UI 전환 옵션)의 **의미·기본값·허용 범위**를 정리합니다.

---

## 1. `monitors.json` — 모니터링 대상 설정

프로젝트(또는 포터블) 폴더 루트의 `monitors.json`을 편집하거나 웹 UI에서 변경합니다.  
JSONC 한 줄 주석(`//`)과 블록 주석(`/* */`)을 모두 지원하며, 웹 UI의 변경 사항이 파일에 자동 동기화됩니다.

| 필드 | 필수 | 타입 | 기본값 | 허용 범위 | 설명 |
|---|---:|---|---:|---|---|
| `name` | O | 문자열 | — | 1~160자 | 대시보드·월보드 HUD에 표시할 사이트 이름 |
| `url` | O | 문자열 | — | `http://` 또는 `https://` | 점검 대상 URL (자체 서명·만료 HTTPS도 자동 접속) |
| `intervalSec` | X | 정수 | `5` | `1` ~ `86400`초 | 자동 HTTP 점검 주기 (20개 사이트 기준 30~60초 권장) |
| `timeoutMs` | X | 정수 | `5000` | `100` ~ `120000`ms | HTTP 응답 대기 제한 시간 |
| `allowPrivateHosts` | X | 불리언 | `false` | `true` / `false` | `localhost`, `127.0.0.1`, `10.x`, `172.16-31.x`, `192.168.x` 사내망/사설 IP 허용 여부 |
| `expectedKeyword` | X | 문자열 | 없음 | 임의 문자열 | HTML 본문에 반드시 포함되어야 할 문구 (누락 시 `200 OK`여도 `DOWN` 판정) |
| `paused` | X | 불리언 | `false` | `true` / `false` | `true`면 목록에만 유지하고 자동 점검 일시정지 |

---

## 2. 환경 변수 — 부하·캡처·브라우저 제어

PowerShell 또는 배치 파일(`SitePulse.bat`) 상단에서 `set` / `$env:`로 설정할 수 있습니다.  
*(이전 버전 호환을 위해 `SITE_SCAN_*` 접두사도 폴백으로 인식합니다.)*

| 환경 변수 | 기본값 | 허용 범위 | 설명 |
|---|---:|---|---|
| `SITE_PULSE_DISABLE_SCREENSHOTS` | 미설정 | `"1"` | `"1"` 설정 시 헤드리스 브라우저 화면 캡처를 완전히 비활성화 (최저 부하 / EDR 민감 환경 권장) |
| `SITE_PULSE_SCREENSHOT_INTERVAL_MS` | `300000` (5분) | `30000` 이상 | 대상 사이트별 화면 재캡처 최소 간격 (밀리초) |
| `SITE_PULSE_SCREENSHOT_INITIAL_DELAY_MS` | `30000` (30초) | `5000` 이상 | 사이트 등록/시작 후 첫 화면 캡처 대기 시간 |
| `SITE_PULSE_SCREENSHOT_CONCURRENCY` | `1` | `1` 이상 | 동시에 실행할 헤드리스 브라우저 개수 |
| `SITE_PULSE_MONITOR_CONCURRENCY` | `4` | `1` 이상 | 동시에 실행할 HTTP 점검 요청 수 |
| `SITE_PULSE_BROWSER_PATH` | 자동 탐지 | 실행 파일 경로 | Edge/Chrome 실행 경로를 수동 지정 (예: `C:\Custom\msedge.exe`) |

### 업무망 부하 최소화 설정 예시 (PowerShell)

```powershell
# 예 1) 화면 캡처 끄고 순수 HTTP 상태·응답시간·장애 로그만 가볍게 관제
$env:SITE_PULSE_DISABLE_SCREENSHOTS = "1"
$env:SITE_PULSE_MONITOR_CONCURRENCY = "2"
node dist\cli.js ui --open

# 예 2) 10분마다 1개 브라우저로만 실제 화면 캡처
$env:SITE_PULSE_SCREENSHOT_INTERVAL_MS = "600000"
$env:SITE_PULSE_SCREENSHOT_CONCURRENCY = "1"
node dist\cli.js ui --open
```

### `SitePulse.bat`에 영구 적용하는 방법
`SitePulse.bat` 파일에서 `echo Starting SitePulse...` 바로 위에 아래처럼 원하는 줄을 추가하면 매번 자동 적용됩니다.

```bat
set SITE_PULSE_SCREENSHOT_INTERVAL_MS=600000
set SITE_PULSE_MONITOR_CONCURRENCY=2
```

---

## 3. SSL/TLS 인증서 처리

- **HTTP 점검**: `SitePulse`의 HTTPS 점검 클라이언트는 기본적으로 `rejectUnauthorized: false` 및 호스트명 검증 무시(`checkServerIdentity: () => undefined`)로 동작하여 자체 서명·만료·사내 CA·IP 기반 HTTPS 사이트에도 차단 없이 접속합니다.
- **헤드리스 화면 캡처**: Edge/Chrome 실행 시 `--ignore-certificate-errors`, `--allow-insecure-localhost` 플래그를 자동 적용합니다.
- **적용 범위**: `SitePulse` 내부 모니터링 요청과 임시 브라우저 프로필에만 적용되며 Windows OS 인증서 저장소나 다른 앱에는 영향을 주지 않습니다.

---

## 4. 라이브 월보드 화면 설정 (웹 UI)

| 설정 | 기본값 | 선택 가능 값 | 설명 |
|---|---:|---|---|
| 순차 전환 간격 | `5초` | `3초`, `5초`, `8초`, `15초`, `30초` | 다음 사이트로 자동 전환되는 대기 시간 |
| 화면 전환 효과 | `✨ 시네마 커튼 와이프` | `시네마 커튼 와이프`, `3D 커버플로우`, `3D 큐브 회전`, `3D 카드 플립`, `아이리스 조리개`, `스르륵 슬라이드`, `시네마 줌`, `크로스페이드`, `시네마 자동 믹스` | 슬라이드 전환 시 재생되는 GPU 가속 CSS 모션 |
| 화면 전환 속도 | `천천히 (1.4초)` | `보통 (1.0초)`, `천천히 (1.4초)`, `아주 천천히 (2.2초)` | 전환 애니메이션 재생 시간 |
| 전용 월보드 URL | — | `?view=live&standalone=1` | 상단 바·사이드바 없이 월보드만 전체 창 표시 |
| 특정 사이트 바로 열기 | — | `?view=live&target=<targetId>` | 지정한 사이트를 첫 화면으로 월보드 실행 |
| DB 뷰어 바로 열기 | — | `?view=db` | `site-pulse.db` 조회 전용 뷰어를 바로 표시 |

---

## 4-1. DB 뷰어 API (조회 전용)

`site-pulse.db`를 읽기 전용으로 노출하는 내부 API입니다. 기본 바인딩이 `127.0.0.1`이고 `POST`는 `Origin` 검증을 통과해야 하며, 모든 경로가 쓰기를 수행하지 않습니다.

| 메서드 | 경로 | 설명 |
|---|---|---|
| `GET` | `/api/db` | 파일 크기·페이지 수·테이블별 행 수/용량 등 DB 요약 |
| `GET` | `/api/db/tables/{table}/rows` | 행 목록. 쿼리: `limit`(1~1000), `offset`, `order`, `dir`(`asc`/`desc`), `q`(전체 컬럼 검색), `filters`(컬럼별 필터 JSON) |
| `GET` | `/api/db/tables/{table}/rows/{rowid}` | 행 1건의 전체 값(긴 텍스트 미절단) |
| `GET` | `/api/db/tables/{table}/schema` | DDL·컬럼·인덱스·외래키 |
| `GET` | `/api/db/tables/{table}/export.csv` | 필터·정렬을 그대로 적용한 UTF-8 BOM CSV (최대 200,000행) |
| `POST` | `/api/db/query` | 조회 전용 SQL 실행. 본문 `{"sql":"SELECT ...","limit":500}` |

> `POST /api/db/query`는 `SELECT` / `WITH` / `VALUES` / `PRAGMA` / `EXPLAIN`으로 시작하는 **단일 문장**만 허용하고, 실행 중에는 SQLite `PRAGMA query_only`가 켜져 엔진 레벨에서 쓰기를 거부합니다.

### 컬럼별 필터 (`filters` 파라미터)

`filters`는 URL 인코딩한 JSON 배열이며, 여러 조건은 모두 **AND**로 결합되고 `q`(전체 검색)와도 AND로 함께 적용됩니다. 값은 컬럼 타입(`INTEGER`/`TEXT`/`BLOB`)에 맞춰 서버에서 자동 변환됩니다.

```jsonc
[
  { "column": "checked_at", "op": "between",
    "value": "2026-12-11T00:00:00.000Z", "value2": "2026-12-11T12:00:00.000Z",
    "isDate": true },
  { "column": "duration_ms", "op": "gte", "value": "300" },
  { "column": "healthy", "op": "equals", "value": "0" },
  { "column": "error", "op": "isNotNull" }
]
```

| 필드 | 필수 | 설명 |
|---|---|---|
| `column` | O | 대상 컬럼명. 존재하지 않으면 `400 BAD_REQUEST` |
| `op` | O | `contains` `notContains` `equals` `notEquals` `startsWith` `endsWith` `gt` `gte` `lt` `lte` `between` `isNull` `isNotNull` |
| `value` | 조건부 | `between`이면 시작 값, 그 외 비교·문자열 조건의 값 |
| `value2` | 조건부 | `between`의 끝 값 |
| `isDate` | X | `true`면 `value`/`value2`를 ISO-8601로 정규화한 뒤 타임스탬프로 비교 (초 단위까지 정확) |

> `BLOB` 컬럼은 `isNull`/`isNotNull` 외 필터를 지원하지 않으며, 최대 64개까지 지정할 수 있습니다.

---

## 5. CLI 명령어 및 서버 옵션

### 실행 파일 선택

| 파일 | 설명 |
|---|---|
| `SitePulse.exe` | 포터블 실행 파일 하나에 서버가 포함. 인자 없이 실행하면 `ui --open` 과 동일하며, 이미 실행 중이면 기존 인스턴스를 재사용합니다 |
| `SitePulse.bat` | `SitePulse.exe` 에 인자를 그대로 전달 (`SitePulse.bat ui --port 4200`). cmd 명령만 사용하며 PowerShell 을 호출하지 않습니다 |
| `run.py` | `python run.py [인자]`. `SitePulse.exe` → 번들 런타임 → `dist/cli.js` 순으로 찾아 실행합니다 (표준 라이브러리만 사용) |

### `site-pulse ui` (웹 대시보드 & 실시간 스케줄러)

| 옵션 | 기본값 | 설명 |
|---|---:|---|
| `--host <host>` | `127.0.0.1` | 바인딩 주소 (사내 공유가 필요할 때만 `0.0.0.0` 등 지정, 기본 로컬 전용 권장) |
| `--port <n>` | `4174` | HTTP 포트 (사용 중이면 자동으로 빈 포트 할당) |
| `--db <path>` | `site-pulse.db` | SQLite DB 파일 경로 |
| `--monitors-file <path>` | `<db폴더>/monitors.json` | 사전 등록 및 양방향 동기화 JSON 경로 |
| `--open` | `false` | 실행 후 기본 브라우저 자동 열기 |
| `--static-dir <dir>` | `dist/web` | 빌드된 웹 자산 디렉터리 |

### `site-pulse list` / `site-pulse check`

```powershell
# 등록된 URL과 최신 상태 출력 (--json 지원)
node dist/cli.js list --db site-pulse.db --monitors-file monitors.json

# 모든 등록 사이트를 즉시 1회 점검 후 결과 출력 (--json 지원)
node dist/cli.js check --db site-pulse.db --monitors-file monitors.json
```

---

## 6. 데이터 저장 위치

| 데이터 | 저장 위치 |
|---|---|
| 모니터링 대상, 누적 점검 로그, HTML 스냅샷, PNG 스크린샷 | `site-pulse.db` (SQLite) |
| 모니터링 URL 사전 등록 / 양방향 동기화 설정 | `monitors.json` |
| 포터블 배포 패키지 | `release/SitePulse-Portable/` |
