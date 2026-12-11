import type {
  ApiErrorResponse,
  MonitorCheckRecord,
  MonitorEvent,
  MonitorListResponse,
  MonitorLogQuery,
  MonitorLogsResponse,
  MonitorTarget,
  MonitorTargetInput,
} from '../../../src/types/monitor.js';
import type {
  DbColumnFilter,
  DbInfo,
  DbQueryResponse,
  DbRowResponse,
  DbRowsQuery,
  DbRowsResponse,
  DbSchemaResponse,
} from '../../../src/types/db.js';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const body = (await response.json()) as Partial<ApiErrorResponse>;
      if (typeof body.error === 'string' && body.error.length > 0) message = body.error;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    throw new Error(message);
  }

  return (await response.json()) as T;
}

export function fetchMonitors(): Promise<MonitorListResponse> {
  return requestJson<MonitorListResponse>('/api/monitors');
}

export function addMonitor(input: MonitorTargetInput): Promise<MonitorTarget> {
  return requestJson<MonitorTarget>('/api/monitors', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function deleteMonitor(id: string): Promise<void> {
  await requestJson<{ deleted: boolean; id: string }>(`/api/monitors/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function toggleMonitor(id: string): Promise<MonitorTarget> {
  const response = await requestJson<{ target: MonitorTarget }>(
    `/api/monitors/${encodeURIComponent(id)}/toggle`,
    { method: 'POST' },
  );
  return response.target;
}

export async function checkMonitor(id: string): Promise<MonitorCheckRecord> {
  const response = await requestJson<{ check: MonitorCheckRecord }>(
    `/api/monitors/${encodeURIComponent(id)}/check`,
    { method: 'POST' },
  );
  return response.check;
}

export function checkAllMonitors(): Promise<MonitorListResponse> {
  return requestJson<MonitorListResponse>('/api/monitors/check-all', { method: 'POST' });
}

export function openMonitorEvents(
  onEvent: (event: MonitorEvent) => void,
  onError?: () => void,
): () => void {
  const source = new EventSource('/api/monitors/events');
  source.onmessage = (message) => {
    try {
      onEvent(JSON.parse(message.data) as MonitorEvent);
    } catch {
      onError?.();
    }
  };
  source.onerror = () => onError?.();
  return () => source.close();
}

export function getMonitorSnapshotUrl(id: string): string {
  return `/api/monitors/${encodeURIComponent(id)}/snapshot`;
}

export function getMonitorScreenshotUrl(id: string, version?: string): string {
  const base = `/api/monitors/${encodeURIComponent(id)}/screenshot`;
  return version ? `${base}?v=${encodeURIComponent(version)}` : base;
}

export function refreshMonitorScreenshot(id: string): Promise<{ updatedAt: string }> {
  return requestJson<{ updatedAt: string }>(
    `/api/monitors/${encodeURIComponent(id)}/screenshot`,
    { method: 'POST' },
  );
}

export function refreshAllMonitorScreenshots(): Promise<{ queued: number }> {
  return requestJson<{ queued: number }>('/api/monitors/screenshots/refresh', {
    method: 'POST',
  });
}

export function updateAllMonitorIntervals(intervalSec: number): Promise<MonitorListResponse> {
  return requestJson<MonitorListResponse>('/api/monitors/interval', {
    method: 'POST',
    body: JSON.stringify({ intervalSec }),
  });
}

export async function updateMonitorInterval(id: string, intervalSec: number): Promise<MonitorTarget> {
  const response = await requestJson<{ target: MonitorTarget }>(
    `/api/monitors/${encodeURIComponent(id)}/interval`,
    {
      method: 'POST',
      body: JSON.stringify({ intervalSec }),
    },
  );
  return response.target;
}

export function fetchMonitorLogs(id: string, query: MonitorLogQuery = {}): Promise<MonitorLogsResponse> {
  const params = new URLSearchParams();
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  if (query.status && query.status !== 'all') params.set('status', query.status);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  const qs = params.toString();
  return requestJson<MonitorLogsResponse>(`/api/monitors/${encodeURIComponent(id)}/logs${qs ? `?${qs}` : ''}`);
}

/* ------------------------------------------------------------------ *
 * Read-only SQLite DB viewer
 * ------------------------------------------------------------------ */

function dbRowsParams(query: DbRowsQuery = {}): string {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  if (query.orderBy) params.set('order', query.orderBy);
  if (query.orderDir) params.set('dir', query.orderDir);
  if (query.search) params.set('q', query.search);
  if (query.filters && query.filters.length > 0) params.set('filters', JSON.stringify(query.filters));
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function fetchDbInfo(): Promise<DbInfo> {
  return requestJson<DbInfo>('/api/db');
}

export function fetchDbSchema(table: string): Promise<DbSchemaResponse> {
  return requestJson<DbSchemaResponse>(`/api/db/tables/${encodeURIComponent(table)}/schema`);
}

export function fetchDbRows(table: string, query: DbRowsQuery = {}): Promise<DbRowsResponse> {
  return requestJson<DbRowsResponse>(`/api/db/tables/${encodeURIComponent(table)}/rows${dbRowsParams(query)}`);
}

export function fetchDbRow(table: string, rowId: number): Promise<DbRowResponse> {
  return requestJson<DbRowResponse>(`/api/db/tables/${encodeURIComponent(table)}/rows/${rowId}`);
}

export function runDbQuery(sql: string, limit = 500): Promise<DbQueryResponse> {
  return requestJson<DbQueryResponse>('/api/db/query', {
    method: 'POST',
    body: JSON.stringify({ sql, limit }),
  });
}

export function getDbExportUrl(table: string, query: DbRowsQuery = {}): string {
  const params = new URLSearchParams();
  if (query.orderBy) params.set('order', query.orderBy);
  if (query.orderDir) params.set('dir', query.orderDir);
  if (query.search) params.set('q', query.search);
  const filters: DbColumnFilter[] | undefined = query.filters;
  if (filters && filters.length > 0) params.set('filters', JSON.stringify(filters));
  const qs = params.toString();
  return `/api/db/tables/${encodeURIComponent(table)}/export.csv${qs ? `?${qs}` : ''}`;
}
