export interface RedirectHop {
  url: string;
  statusCode: number;
  location: string;
}

export interface FetchRequest {
  url: string;
  method?: 'GET' | 'HEAD';
  headers?: Record<string, string>;
  timeoutMs: number;
  maxRedirects: number;
  maxBodyBytes: number;
  allowPrivateHosts: boolean;
  /** Ignore TLS/SSL certificate errors (self-signed, expired, mismatched host). Defaults to true in SitePulse. */
  ignoreSslErrors?: boolean;
  allowedHosts?: string[];
  textOnly?: boolean;
  signal?: AbortSignal;
}

export interface FetchResponse {
  requestedUrl: string;
  finalUrl: string;
  statusCode: number;
  ok: boolean;
  headers: Record<string, string>;
  setCookies: string[];
  contentType: string;
  body: string;
  bodyBytes: number;
  truncated: boolean;
  skippedBinary: boolean;
  redirectChain: RedirectHop[];
  durationMs: number;
  fetchedAt: string;
  error?: string;
  errorCode?:
    | 'TIMEOUT'
    | 'REDIRECT_LOOP'
    | 'MAX_REDIRECTS'
    | 'BODY_TOO_LARGE'
    | 'SSRF_BLOCKED'
    | 'SCOPE_BLOCKED'
    | 'NETWORK_ERROR'
    | 'INVALID_URL'
    | 'ABORTED';
}

export interface Fetcher {
  readonly name: string;
  fetch(request: FetchRequest): Promise<FetchResponse>;
  close?(): Promise<void>;
}

export interface MonitorTarget {
  id: string;
  name: string;
  url: string;
  intervalSec: number;
  timeoutMs: number;
  allowPrivateHosts: boolean;
  expectedKeyword?: string;
  paused: boolean;
  createdAt: string;
}

export interface MonitorTargetInput {
  name: string;
  url: string;
  intervalSec: number;
  timeoutMs: number;
  allowPrivateHosts: boolean;
  expectedKeyword?: string;
}

export interface MonitorCheckRecord {
  id: string;
  targetId: string;
  checkedAt: string;
  statusCode: number;
  healthy: boolean;
  durationMs: number;
  finalUrl: string;
  title?: string;
  h1?: string;
  previewText?: string;
  bodyBytes: number;
  frameBlocked: boolean;
  keywordMatched?: boolean;
  error?: string;
  errorCode?: string;
}

export interface MonitorStatusCounts {
  s2xx: number;
  s3xx: number;
  s4xx: number;
  s5xx: number;
  err: number;
}

export interface MonitorTargetSummary {
  target: MonitorTarget;
  latestCheck?: MonitorCheckRecord;
  recentChecks: MonitorCheckRecord[];
  uptimePercent: number;
  avgDurationMs: number;
  statusCounts: MonitorStatusCounts;
  screenshotUpdatedAt?: string;
}

export interface MonitorListResponse {
  monitors: MonitorTargetSummary[];
  overview: {
    totalSites: number;
    healthySites: number;
    degradedSites: number;
    avgDurationMs: number;
    overallUptimePercent: number;
    statusCounts: MonitorStatusCounts;
  };
}

export interface MonitorEvent {
  type: 'check' | 'target-added' | 'target-removed' | 'target-updated';
  timestamp: string;
  targetId: string;
  check?: MonitorCheckRecord;
}

export type MonitorLogStatusFilter = 'all' | 'down' | 'ok' | '4xx' | '5xx' | 'err';

export interface MonitorLogQuery {
  from?: string;
  to?: string;
  status?: MonitorLogStatusFilter;
  limit?: number;
  offset?: number;
}

export interface MonitorLogsResponse {
  target: MonitorTarget;
  totalCount: number;
  downCount: number;
  avgDurationMs: number;
  logs: MonitorCheckRecord[];
}

export interface ApiErrorResponse {
  error: string;
  code: string;
}

export interface UiServerOptions {
  host: string;
  port: number;
  dbPath: string;
  staticDir?: string;
  openBrowser?: boolean;
  monitorsFilePath?: string;
}

export interface UiServerHandle {
  url: string;
  host: string;
  port: number;
  close(): Promise<void>;
}
