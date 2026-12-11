import * as React from 'react';
import { useEffect, useMemo, useState } from 'react';
import type { MonitorListResponse } from '../../src/types/monitor.js';
import { DbViewerView } from './components/DbViewer.js';
import { LiveWallboardView, MonitorView } from './components/MonitorView.js';

type MainView = 'Monitor' | 'Live' | 'Db';
type SidebarStatusFilter = 'all' | 'err' | '5xx' | '4xx' | 'ok';

function readInitialRoute(): { view: MainView; targetId: string; standalone: boolean } {
  if (typeof window === 'undefined') return { view: 'Monitor', targetId: '', standalone: false };
  const params = new URLSearchParams(window.location.search);
  const rawView = params.get('view');
  const targetId = params.get('target') ?? '';
  const standalone = params.get('standalone') === '1';
  if (rawView === 'live') return { view: 'Live', targetId, standalone };
  if (rawView === 'db') return { view: 'Db', targetId, standalone: false };
  return { view: 'Monitor', targetId, standalone: false };
}

export function App() {
  const initialRoute = readInitialRoute();
  const [view, setView] = useState<MainView>(initialRoute.view);
  const [standaloneLive] = useState(initialRoute.standalone);
  const [liveTargetId, setLiveTargetId] = useState(initialRoute.targetId);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [globalQuery, setGlobalQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<SidebarStatusFilter>('all');
  const [openAddTick, setOpenAddTick] = useState(0);
  const [monitorSnapshot, setMonitorSnapshot] = useState<MonitorListResponse | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const bucketCounts = useMemo(() => {
    const counts = { all: 0, ok: 0, '4xx': 0, '5xx': 0, err: 0 };
    if (!monitorSnapshot) return counts;
    counts.all = monitorSnapshot.monitors.length;
    for (const item of monitorSnapshot.monitors) {
      const code = item.latestCheck?.statusCode ?? 0;
      if (!item.latestCheck || code === 0 || Boolean(item.latestCheck.error)) counts.err += 1;
      else if (code >= 500) counts['5xx'] += 1;
      else if (code >= 400) counts['4xx'] += 1;
      else counts.ok += 1;
    }
    return counts;
  }, [monitorSnapshot]);

  const slowestOrDegraded = useMemo(() => {
    if (!monitorSnapshot) return [];
    return [...monitorSnapshot.monitors]
      .sort((a, b) => {
        const aDown = a.latestCheck && !a.latestCheck.healthy ? 1 : 0;
        const bDown = b.latestCheck && !b.latestCheck.healthy ? 1 : 0;
        if (aDown !== bDown) return bDown - aDown;
        return (b.latestCheck?.durationMs ?? 0) - (a.latestCheck?.durationMs ?? 0);
      })
      .slice(0, 5);
  }, [monitorSnapshot]);

  if (standaloneLive && view === 'Live') {
    return (
      <div className="wt-standalone-shell">
        <LiveWallboardView initialTargetId={liveTargetId || undefined} standalone />
      </div>
    );
  }

  // The DB viewer needs the full canvas width, so the monitor filter sidebar
  // steps aside while it is open.
  const sidebarVisible = sidebarOpen && view !== 'Db';

  return (
    <div className={`ub-app ${sidebarVisible ? '' : 'is-sidebar-collapsed'}`}>
      <header className="ub-header">
        <div className="ub-header-left">
          {view !== 'Db' && (
          <button
            type="button"
            className="ub-collapse-circle"
            title={sidebarOpen ? '사이드바 접기' : '사이드바 펼치기'}
            aria-label={sidebarOpen ? '사이드바 접기' : '사이드바 펼치기'}
            onClick={() => setSidebarOpen((open) => !open)}
          >
            {sidebarOpen ? '◧' : '◨'}
          </button>
          )}
          <a
            className="ub-wordmark"
            href="#"
            onClick={(event) => {
              event.preventDefault();
              setView('Monitor');
            }}
          >
            <span className="ub-wordmark-dot" aria-hidden="true" />
            <span>site <strong>pulse</strong></span>
          </a>
          <nav className="ub-top-nav" aria-label="주 메뉴">
            <button
              type="button"
              className={`ub-top-link ${view === 'Monitor' ? 'is-active' : ''}`}
              onClick={() => setView('Monitor')}
            >
              URL 모니터링
            </button>
            <button
              type="button"
              className={`ub-top-link ${view === 'Live' ? 'is-active' : ''}`}
              onClick={() => setView('Live')}
            >
              라이브 화면
              <span className="ub-neon-dot" aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`ub-top-link ${view === 'Db' ? 'is-active' : ''}`}
              onClick={() => setView('Db')}
              title="로컬 SQLite(site-pulse.db) 열람"
            >
              DB 뷰어
            </button>
            <span className="ub-nav-sep" aria-hidden="true" />
            <a
              className="ub-top-link ub-top-ext"
              href="?view=live&standalone=1"
              target="_blank"
              rel="noopener noreferrer"
            >
              월보드 새 창 ↗
            </a>
          </nav>
        </div>

        <div className="ub-header-center">
          <label className="ub-search-pill">
            <span className="ub-search-icon" aria-hidden="true">⌕</span>
            <input
              type="search"
              value={globalQuery}
              onChange={(event) => {
                setGlobalQuery(event.target.value);
                if (view !== 'Monitor') setView('Monitor');
              }}
              placeholder="사이트 이름이나 URL을 검색해주세요."
              aria-label="사이트 이름 또는 URL 검색"
            />
          </label>
        </div>

        <div className="ub-header-right">
          <span className="ub-status-pill" title="로컬 SQLite(site-pulse.db) 실시간 관제">
            <span>LIVE</span>
            <span className="ub-neon-dot" aria-hidden="true" />
          </span>
          <button
            type="button"
            className="ub-ghost-btn"
            aria-label={`${theme === 'dark' ? '라이트' : '다크'} 테마로 전환`}
            onClick={() => setTheme((current) => (current === 'dark' ? 'light' : 'dark'))}
          >
            <span>{theme === 'dark' ? '☼' : '☾'}</span>
            <span>{theme === 'dark' ? '다크' : '라이트'}</span>
          </button>
          <button
            type="button"
            className="ub-primary-pill"
            onClick={() => {
              setView('Monitor');
              setOpenAddTick((n) => n + 1);
            }}
          >
            + URL 추가
          </button>
        </div>
      </header>

      <div className="ub-body">
        {sidebarVisible && (
        <aside className={`ub-sidebar ${sidebarOpen ? '' : 'is-collapsed'}`} aria-label="관제 필터 사이드바">
          <div className="ub-sidebar-head">
            <div className="ub-sidebar-title-group">
              <h2>관제 필터</h2>
              <p>등록된 사이트 상태별로 빠르게 추려보세요.</p>
            </div>
          </div>

          <div className="ub-sidebar-section">
            <div className="ub-section-label">
              <span>상태 필터</span>
              <span className="ub-badge-count">{bucketCounts.all}</span>
            </div>
            <div className="ub-filter-list">
              {(
                [
                  ['all', '전체 사이트', bucketCounts.all, 'neutral'],
                  ['ok', '정상 응답 (2xx·3xx)', bucketCounts.ok, 'ok'],
                  ['4xx', '요청 오류 (4xx)', bucketCounts['4xx'], 'warn'],
                  ['5xx', '서버 오류 (5xx)', bucketCounts['5xx'], 'down'],
                  ['err', '접속 불가 (ERR)', bucketCounts.err, 'down'],
                ] as const
              ).map(([key, label, count, tone]) => (
                <button
                  key={key}
                  type="button"
                  className={`ub-check-row ${statusFilter === key ? 'is-checked' : ''}`}
                  onClick={() => {
                    setStatusFilter(key);
                    setView('Monitor');
                  }}
                >
                  <span className={`ub-checkbox ${statusFilter === key ? 'is-checked' : ''}`} aria-hidden="true">
                    {statusFilter === key ? '✓' : ''}
                  </span>
                  <span className="ub-check-label">{label}</span>
                  <span className={`ub-check-count tone-${tone}`}>({count})</span>
                </button>
              ))}
            </div>
          </div>

          <div className="ub-sidebar-widget">
            <div className="ub-widget-title">
              <span aria-hidden="true">🔥</span>
              <strong>실시간 관제 현황</strong>
            </div>
            {monitorSnapshot && monitorSnapshot.monitors.length > 0 ? (
              <>
                <div className="ub-mini-metrics">
                  <div>
                    <span>가동률</span>
                    <strong>{monitorSnapshot.overview.overallUptimePercent}%</strong>
                  </div>
                  <div>
                    <span>평균 응답</span>
                    <strong>{monitorSnapshot.overview.avgDurationMs}ms</strong>
                  </div>
                  <div>
                    <span>정상 / 전체</span>
                    <strong>
                      {monitorSnapshot.overview.healthySites}/{monitorSnapshot.overview.totalSites}
                    </strong>
                  </div>
                </div>
                <ol className="ub-rank-list">
                  {slowestOrDegraded.map((item, idx) => {
                    const down = item.latestCheck && !item.latestCheck.healthy;
                    return (
                      <li key={item.target.id}>
                        <button
                          type="button"
                          className="ub-rank-item"
                          onClick={() => {
                            setLiveTargetId(item.target.id);
                            setView('Live');
                          }}
                        >
                          <span className="ub-rank-num">{idx + 1}</span>
                          <span className={`ub-rank-dot ${down ? 'is-down' : 'is-ok'}`} aria-hidden="true" />
                          <span className="ub-rank-name">{item.target.name}</span>
                          <span className="ub-rank-ms mono">
                            {down ? (item.latestCheck?.statusCode || 'ERR') : `${item.latestCheck?.durationMs ?? 0}ms`}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </>
            ) : (
              <p className="ub-widget-empty">등록된 URL이 없어요. 상단의 URL 추가 버튼으로 시작해보세요.</p>
            )}
          </div>

          <div className="ub-sidebar-footer-card">
            <strong>로컬 전용 DB 저장</strong>
            <p>모든 점검 로그와 실제 렌더링 스크린샷은 외부 전송 없이 이 PC의 <code>site-pulse.db</code>와 <code>monitors.json</code>에만 저장돼요.</p>
          </div>
        </aside>
        )}

        <main className="ub-main">
          <div className={`ub-content ${view === 'Db' ? 'is-wide' : ''}`}>
            {view === 'Monitor' && (
              <MonitorView
                externalQuery={globalQuery}
                onExternalQueryChange={setGlobalQuery}
                externalStatusFilter={statusFilter}
                onExternalStatusFilterChange={setStatusFilter}
                openAddTick={openAddTick}
                onDataChange={setMonitorSnapshot}
                onOpenLive={(targetId) => {
                  setLiveTargetId(targetId ?? '');
                  setView('Live');
                }}
              />
            )}
            {view === 'Live' && <LiveWallboardView initialTargetId={liveTargetId || undefined} />}
            {view === 'Db' && <DbViewerView />}
          </div>
        </main>
      </div>
    </div>
  );
}
