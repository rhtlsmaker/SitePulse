/**
 * Build the no-install portable package.
 *
 * The default layout keeps the **digitally signed OpenJS `node.exe`** next to a
 * plain JavaScript bundle. That combination is not flagged by endpoint security
 * products, unlike a custom single-file executable built with Node SEA (which
 * is unsigned by nature).
 *
 * A single-file `SitePulse.exe` can still be produced on demand with
 * `npm run build:exe`; see scripts/build-exe.mjs.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(rootDir, 'release', 'SitePulse-Portable');
const runtimeDir = join(outDir, 'runtime');
const appDir = join(outDir, 'app');
const webDir = join(outDir, 'web');
const isWindows = process.platform === 'win32';

console.log('[1/4] Building web UI (vite build)...');
execFileSync(
  isWindows ? 'cmd.exe' : 'npm',
  isWindows ? ['/c', 'npm', 'run', 'build:web'] : ['run', 'build:web'],
  { cwd: rootDir, stdio: 'inherit' },
);

console.log('[2/4] Preparing portable output directory...');
rmSync(outDir, { recursive: true, force: true });
mkdirSync(runtimeDir, { recursive: true });
mkdirSync(appDir, { recursive: true });
mkdirSync(webDir, { recursive: true });

console.log('[3/4] Bundling backend into a single JavaScript file...');
await build({
  entryPoints: [join(rootDir, 'src', 'cli.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: join(appDir, 'sitepulse.mjs'),
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
  external: ['node:*'],
  minify: true,
});

console.log('[4/4] Copying the signed runtime, web assets, launcher, and docs...');
// copyFileSync preserves the Authenticode signature of the official binary,
// which is what keeps endpoint security products quiet.
const nodeBinName = isWindows ? 'node.exe' : 'node';
copyFileSync(process.execPath, join(runtimeDir, nodeBinName));
cpSync(join(rootDir, 'dist', 'web'), webDir, { recursive: true });
if (existsSync(join(rootDir, 'monitors.example.json'))) {
  copyFileSync(join(rootDir, 'monitors.example.json'), join(outDir, 'monitors.example.json'));
}

let launcherName;
if (isWindows) {
  // Plain cmd only: no PowerShell, no process killing. The app itself reuses an
  // already running instance. Kept as a file so a console window stays open.
  const portableBat = `@echo off
cd /d "%~dp0"
if not "%~1"=="" goto :passthrough
echo Starting SitePulse...
"%~dp0runtime\\node.exe" "%~dp0app\\sitepulse.mjs" ui --open --static-dir "%~dp0web" --db "%~dp0site-pulse.db" --monitors-file "%~dp0monitors.json"
goto :finish
:passthrough
"%~dp0runtime\\node.exe" "%~dp0app\\sitepulse.mjs" %*
:finish
if errorlevel 1 pause
`;
  writeFileSync(join(outDir, 'SitePulse.bat'), portableBat.replace(/\r?\n/g, '\r\n'), 'ascii');
  launcherName = 'SitePulse.bat';
} else {
  const launcher = `#!/bin/sh
cd "$(dirname "$0")" || exit 1
if [ "$#" -gt 0 ]; then
  exec ./runtime/node ./app/sitepulse.mjs "$@"
fi
exec ./runtime/node ./app/sitepulse.mjs ui --open \\
  --static-dir "$(pwd)/web" --db "$(pwd)/site-pulse.db" --monitors-file "$(pwd)/monitors.json"
`;
  writeFileSync(join(outDir, 'SitePulse.sh'), launcher, 'utf8');
  launcherName = 'SitePulse.sh';
}

const portableReadme = `SitePulse 포터블 패키지 (무설치 · 무다운로드 · 업무망/폐쇄망 지원)
====================================================================

1. 실행 방법 (설치 필요 없음)
   - 이 폴더 전체를 원하는 위치에 복사한 뒤 SitePulse.bat 을 더블클릭하세요.
   - Node.js 설치, npm install, 외부 파일 다운로드가 전혀 필요 없습니다.
   - 처음 실행하면 브라우저가 http://127.0.0.1:4174 로 자동 실행됩니다.
   - 이미 실행 중인 상태에서 다시 실행하면 새 프로세스를 띄우지 않고
     "already running" 안내 후 기존 화면을 다시 열기만 합니다(중복 점검 방지).

2. 폴더 구성
   - runtime\\node.exe : OpenJS Foundation 공식 전자서명된 Node.js 실행 파일
   - app\\sitepulse.mjs : 사이트 관제 + DB 뷰어 서버 (읽기 전용 SQL 콘솔 포함)
   - web\\              : 대시보드 화면 자산
   - SitePulse.bat     : 실행 파일 (cmd 명령만 사용, PowerShell 호출 없음)
   - site-pulse.db     : 점검 로그 SQLite DB (없으면 처음 실행 시 자동 생성)
   - monitors.json     : 감시 대상 목록 (없으면 자동 생성)

3. 왜 exe 하나가 아니라 폴더인가요? (백신 오탐 방지)
   - 실행 파일을 직접 만들면 전자서명이 없어 Bitdefender 등 백신이
     악성코드로 오탐하는 경우가 있습니다.
   - 이 패키지는 서명된 공식 node.exe 로 앱을 실행하는 방식이라
     백신 오탐 없이 사내망에서 그대로 쓸 수 있습니다.
   - 사내 정책상 단일 exe 가 꼭 필요하고 무서명 exe 허용이 확인된 환경이라면
     소스 저장소에서 npm run build:exe 로 SitePulse.exe 를 만들 수 있습니다.

4. 사이트 미리 등록하기 (monitors.json 설정)
   - monitors.example.json을 monitors.json으로 복사한 뒤 메모장에서 편집하세요.
   - 사내망/사설 IP(localhost, 10.x, 172.16-31.x, 192.168.x)는 반드시
     "allowPrivateHosts": true 로 지정해야 점검됩니다.
   - 자체 서명(Self-signed)·만료·사내 CA HTTPS 인증서는 별도 설정 없이 자동 접속·캡처됩니다.
   - 웹 화면에서 추가/수정한 사이트도 monitors.json과 site-pulse.db에 자동 저장됩니다.

5. 부하 조절 (선택 · SitePulse.bat 상단에 set으로 추가 가능)
   - set SITE_PULSE_DISABLE_SCREENSHOTS=1         (화면 캡처 완전 비활성화)
   - set SITE_PULSE_SCREENSHOT_INTERVAL_MS=600000 (10분마다 화면 캡처, 기본 5분)
   - set SITE_PULSE_MONITOR_CONCURRENCY=2         (동시 HTTP 점검 수, 기본 4)

6. 라이브 월보드 활용
   - 상단 '라이브 화면' 또는 '월보드 새 창' (?view=live&standalone=1) 사용
   - 8종 시네마틱 전환 효과(커튼 와이프·3D 커버플로우·3D 큐브·3D 플립·아이리스 등)와
     자동 믹스, 전환 속도(1.0초/1.4초/2.2초), 단축키(←/→/Space)를 지원합니다.

7. DB 뷰어 (조회 전용)
   - 상단 메뉴 'DB 뷰어' (?view=db)에서 site-pulse.db의 모든 테이블을 직접 열람합니다.
   - 각 컬럼 헤더의 깔때기 버튼으로 컬럼별 필터를 걸 수 있고, checked_at 같은
     시각 컬럼은 초 단위까지 시작·종료를 지정하거나 최근 1시간/오늘/24시간/7일/30일
     프리셋으로 바로 좁힐 수 있습니다.
   - 상단 우측 '컬럼 n/m' 버튼으로 표시할 컬럼을 숨길 수 있고, 선택은 테이블별로 저장됩니다.
   - SQL 콘솔은 SELECT/WITH/VALUES/PRAGMA/EXPLAIN 단일 조회문만 실행하는 읽기 전용이며,
     스키마(DDL·인덱스·외래키) 확인과 CSV 내보내기를 지원합니다.

8. 다른 PC로 옮기기
   - 이 폴더 전체를 그대로 복사하면 Node.js 설치 없이 동일하게 실행됩니다.
   - 기존 점검 로그를 함께 옮기려면 site-pulse.db 와 monitors.json 을 함께 복사하세요.

9. 옵션 지정 실행
   - SitePulse.bat ui --port 4200 --open
   - SitePulse.bat list       (등록된 대상 목록 조회)
   - SitePulse.bat check      (즉시 1회 점검)

10. 종료 방법
   - 브라우저만 닫으면 백그라운드 모니터링과 DB 로그 수집이 계속 유지됩니다.
   - 완전히 종료하려면 함께 열린 콘솔 창을 닫거나 Ctrl+C를 누르세요.
`;
writeFileSync(join(outDir, 'README.txt'), portableReadme.replace(/\r?\n/g, '\r\n'), 'utf8');

console.log(`Portable bundle ready at: ${outDir} (launcher: ${launcherName})`);
