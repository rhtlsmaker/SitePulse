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

console.log('[1/4] Building web UI (vite build)...');
execFileSync(
  process.platform === 'win32' ? 'cmd.exe' : 'npm',
  process.platform === 'win32' ? ['/c', 'npm', 'run', 'build:web'] : ['run', 'build:web'],
  { cwd: rootDir, stdio: 'inherit' },
);

console.log('[2/4] Preparing portable output directory...');
rmSync(outDir, { recursive: true, force: true });
mkdirSync(runtimeDir, { recursive: true });
mkdirSync(appDir, { recursive: true });

console.log('[3/4] Bundling backend into a single file (no node_modules needed)...');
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

console.log('[4/4] Copying signed official node.exe, web assets, and launcher...');
const nodeBinName = process.platform === 'win32' ? 'node.exe' : 'node';
copyFileSync(process.execPath, join(runtimeDir, nodeBinName));
cpSync(join(rootDir, 'dist', 'web'), webDir, { recursive: true });
if (existsSync(join(rootDir, 'monitors.example.json'))) {
  copyFileSync(join(rootDir, 'monitors.example.json'), join(outDir, 'monitors.example.json'));
}

const portableBat = `@echo off
cd /d "%~dp0"
echo Starting SitePulse Portable...
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"Name='node.exe'\\" | Where-Object { $_.CommandLine -like '*sitepulse.mjs*ui*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
"%~dp0runtime\\node.exe" "%~dp0app\\sitepulse.mjs" ui --open --static-dir "%~dp0web" --db "%~dp0site-pulse.db" --monitors-file "%~dp0monitors.json"
pause
`;
writeFileSync(join(outDir, 'SitePulse.bat'), portableBat.replace(/\r?\n/g, '\r\n'), 'ascii');

const portableReadme = `SitePulse 포터블 패키지 (무설치 · 무다운로드 · 업무망/폐쇄망 지원)
====================================================================

1. 실행 방법
   - 이 폴더 전체를 원하는 위치에 복사한 뒤 SitePulse.bat을 더블클릭하세요.
   - Node.js 설치, npm install, 외부 파일 다운로드가 전혀 필요 없습니다.
   - 외부 CDN·텔레메트리 호출이 0건이며 OpenJS 공식 디지털 서명 원본 node.exe를 사용합니다.
   - 브라우저가 http://127.0.0.1:4174 로 자동 실행됩니다.

2. 사이트 미리 등록하기 (monitors.json 설정)
   - monitors.example.json을 monitors.json으로 복사한 뒤 메모장에서 편집하세요.
   - 사내망/사설 IP(localhost, 10.x, 172.16-31.x, 192.168.x)는 반드시
     "allowPrivateHosts": true 로 지정해야 점검됩니다.
   - 자체 서명(Self-signed)·만료·사내 CA HTTPS 인증서는 별도 설정 없이 자동 접속·캡처됩니다.
   - 웹 화면에서 추가/수정한 사이트도 monitors.json과 site-pulse.db에 자동 저장됩니다.

3. 부하 조절 (선택 · SitePulse.bat 상단에 set으로 추가 가능)
   - set SITE_PULSE_DISABLE_SCREENSHOTS=1         (화면 캡처 완전 비활성화)
   - set SITE_PULSE_SCREENSHOT_INTERVAL_MS=600000 (10분마다 화면 캡처, 기본 5분)
   - set SITE_PULSE_MONITOR_CONCURRENCY=2         (동시 HTTP 점검 수, 기본 4)

4. 라이브 월보드 활용
   - 상단 '라이브 화면' 또는 '월보드 새 창' (?view=live&standalone=1) 사용
   - 8종 시네마틱 전환 효과(커튼 와이프·3D 커버플로우·3D 큐브·3D 플립·아이리스 등)와
     자동 믹스, 전환 속도(1.0초/1.4초/2.2초), 단축키(←/→/Space)를 지원합니다.

5. 종료 방법
   - 브라우저만 닫으면 백그라운드 모니터링과 DB 로그 수집이 계속 유지됩니다.
   - 완전히 종료하려면 함께 열린 SitePulse.bat 콘솔 창을 닫거나 Ctrl+C를 누르세요.
`;
writeFileSync(join(outDir, 'README.txt'), portableReadme.replace(/\r?\n/g, '\r\n'), 'utf8');

console.log(`Portable bundle ready at: ${outDir}`);
