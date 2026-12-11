# SitePulse 설정 레퍼런스

이 문서는 **SitePulse**에서 사용자가 수정할 수 있는 모든 설정의 의미·기본값·허용 범위를 정리합니다.

## 1. `monitors.json`

프로젝트 루트의 `monitors.json`을 수정하거나 웹 UI에서 변경합니다. JSONC 한 줄(`//`)·블록(`/* */`) 주석을 지원합니다.

| 필드 | 필수 | 기본값 | 허용 범위 | 설명 |
|---|---:|---:|---|---|
| `name` | O | — | 1~160자 | 화면에 표시할 사이트 이름 |
| `url` | O | — | `http://` 또는 `https://` | 점검 대상 URL |
| `intervalSec` | X | `5` | 1~86400초 | 자동 HTTP 점검 주기 |
| `timeoutMs` | X | `5000` | 100~120000ms | 응답 제한시간 |
| `allowPrivateHosts` | X | `false` | `true`/`false` | `localhost`, `192.168.x.x` 등 사설 IP 허용 |
| `expectedKeyword` | X | 없음 | 문자열 | HTML 본문에 반드시 포함되어야 하는 문구 |
| `paused` | X | `false` | `true`/`false` | 자동 점검 일시정지 상태로 등록 유지 |

## 2. 환경 변수 (부하 조절)

| 환경 변수 | 기본값 | 허용 범위 | 설명 |
|---|---:|---|---|
| `SITE_PULSE_DISABLE_SCREENSHOTS` | 미설정 | `"1"` | `1`이면 자동 화면 캡처를 완전히 끔 |
| `SITE_PULSE_SCREENSHOT_INTERVAL_MS` | `300000` (5분) | 30000 이상 | 대상별 화면 캡처 최소 간격 |
| `SITE_PULSE_SCREENSHOT_INITIAL_DELAY_MS` | `30000` (30초) | 5000 이상 | 첫 캡처 전 대기 시간 |
| `SITE_PULSE_SCREENSHOT_CONCURRENCY` | `1` | 1 이상 | 동시에 실행할 headless 브라우저 수 |
| `SITE_PULSE_MONITOR_CONCURRENCY` | `4` | 1 이상 | 동시에 실행할 HTTP 모니터 점검 수 |
| `SITE_PULSE_BROWSER_PATH` | 자동 탐지 | 실행 파일 경로 | Edge/Chrome 실행 파일 경로 직접 지정 |

## 3. CLI / UI 서버 옵션

| CLI 옵션 | 기본값 | 설명 |
|---|---:|---|
| `--host` | `127.0.0.1` | HTTP 바인딩 주소 |
| `--port` | `4174` | HTTP 포트 |
| `--db` | `site-pulse.db` | SQLite DB 경로 |
| `--monitors-file` | `monitors.json` | 사전 등록 및 동기화 JSON 경로 |
| `--open` | `false` | 기본 브라우저 자동 열기 |
| `--static-dir` | `dist/web` | 빌드된 웹 자산 경로 |
