import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MonitorCheckRecord, MonitorListResponse } from '../../src/types/monitor.js';
import { App } from '../../web/src/App.js';
import { openMonitorEvents } from '../../web/src/api/client.js';
import { LiveWallboardView, MonitorView } from '../../web/src/components/MonitorView.js';

const monitorCheck: MonitorCheckRecord = {
  id: 'check-test-01',
  targetId: 'monitor-test-01',
  checkedAt: '2026-03-01T10:00:01.000Z',
  statusCode: 200,
  healthy: true,
  durationMs: 42,
  finalUrl: 'https://example.test/',
  title: '<script>alert(1)</script>',
  h1: 'Example heading',
  previewText: '<script>alert(1)</script>',
  bodyBytes: 1200,
  frameBlocked: true,
  keywordMatched: true,
};

const monitors: MonitorListResponse = {
  monitors: [{
    target: {
      id: 'monitor-test-01',
      name: 'Example <script>alert(1)</script>',
      url: 'https://example.test/',
      intervalSec: 60,
      timeoutMs: 2000,
      allowPrivateHosts: false,
      expectedKeyword: 'Example',
      paused: false,
      createdAt: '2026-03-01T10:00:00.000Z',
    },
    latestCheck: monitorCheck,
    recentChecks: [monitorCheck],
    uptimePercent: 100,
    avgDurationMs: 42,
    statusCounts: { s2xx: 1, s3xx: 0, s4xx: 0, s5xx: 0, err: 0 },
  }],
  overview: {
    totalSites: 1,
    healthySites: 1,
    degradedSites: 0,
    avgDurationMs: 42,
    overallUptimePercent: 100,
    statusCounts: { s2xx: 1, s3xx: 0, s4xx: 0, s5xx: 0, err: 0 },
  },
};

function render(node: React.ReactNode): string {
  return renderToStaticMarkup(node);
}

export function registerWebUiTests() {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('SitePulse web UI', () => {
    it('renders the monitoring-only UIBowl shell without scanner navigation', () => {
      const markup = render(createElement(App));
      expect(markup).toContain('URL 모니터링');
      expect(markup).toContain('라이브 화면');
      expect(markup).toContain('관제 필터');
      expect(markup).toContain('실시간 관제 현황');
      expect(markup).not.toContain('새 스캔');
      expect(markup).not.toContain('공격 스캔');
      expect(markup).not.toContain('스캔 기록');
      expect(markup).not.toContain('분석 탐색기');
    });

    it('renders monitor graphs, fleet history, isolated preview modes, and escaped site content', () => {
      const markup = render(createElement(MonitorView, { initialData: monitors }));
      expect(markup).toContain('응답 시간 및 HTTP 상태');
      expect(markup).toContain('사이트별 가용성 및 HTTP 상태 코드 분포');
      expect(markup).toContain('점검 주기');
      expect(markup).toContain('<svg');
      expect(markup).toContain('최근 점검 이력');
      expect(markup).toContain('정상');
      expect(markup).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(markup).not.toContain('<script>alert(1)</script>');

      const wallboardMarkup = render(createElement(LiveWallboardView, { initialData: monitors }));
      expect(wallboardMarkup).toContain('실시간 화면 미리보기');
      expect(wallboardMarkup).toContain('HTML 스냅샷');
      expect(wallboardMarkup).toContain('sandbox=""');
      expect(wallboardMarkup).toContain('/api/monitors/monitor-test-01/snapshot');
      expect(wallboardMarkup).toContain('새 탭에서 열기');
      expect(wallboardMarkup).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(wallboardMarkup).not.toContain('<script>alert(1)</script>');

      const livePreview = render(createElement(LiveWallboardView, {
        initialData: {
          ...monitors,
          monitors: monitors.monitors.map((summary) => ({
            ...summary,
            latestCheck: { ...monitorCheck, frameBlocked: false },
          })),
        },
      }));
      expect(livePreview).toContain('sandbox="allow-scripts allow-same-origin allow-forms"');
      expect(livePreview).toContain('wt-transition-curtain');

      const multiWallboard = render(createElement(LiveWallboardView, {
        initialData: {
          ...monitors,
          monitors: [
            monitors.monitors[0]!,
            {
              ...monitors.monitors[0]!,
              target: { ...monitors.monitors[0]!.target, id: 'monitor-test-02', name: 'Second Site', url: 'https://second.test/' },
            },
          ],
        },
      }));
      expect(multiWallboard).toContain('시네마 커튼 와이프');
      expect(multiWallboard).toContain('3D 커버플로우');
      expect(multiWallboard).toContain('3D 큐브 회전');
      expect(multiWallboard).toContain('3D 카드 플립');
      expect(multiWallboard).toContain('아이리스 조리개');
      expect(multiWallboard).toContain('시네마 자동 믹스');
      expect(multiWallboard).toContain('천천히 (1.4초)');
      expect(multiWallboard).toContain('아주 천천히 (2.2초)');
      expect(multiWallboard).toContain('wt-stage-dock');
      expect(multiWallboard).toContain('Second Site');
    });

    it('opens and disposes the multi-site monitor event stream', () => {
      const source = {
        onmessage: null as ((event: MessageEvent<string>) => void) | null,
        onerror: null as (() => void) | null,
        close: vi.fn(),
      };
      vi.stubGlobal('EventSource', vi.fn(() => source));
      const dispose = openMonitorEvents(vi.fn());
      expect(EventSource).toHaveBeenCalledWith('/api/monitors/events');
      dispose();
      expect(source.close).toHaveBeenCalledOnce();
    });
  });
}
