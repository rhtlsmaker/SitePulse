import type { IncomingMessage, ServerResponse } from 'node:http';
import { MonitorError, type SiteMonitorManager } from '../monitor/index.js';
import type { MonitorLogStatusFilter, MonitorTargetInput } from '../types/index.js';
import { handleDbApiRequest } from './db-api.js';
import { isAllowedOrigin } from './security.js';

const jsonHeaders = { 'Content-Type': 'application/json; charset=utf-8' };

export function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, jsonHeaders);
  res.end(JSON.stringify(value));
}

export async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch (error) {
    throw new MonitorError('BAD_REQUEST', `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function validMonitorTarget(value: unknown): value is MonitorTargetInput {
  return isRecord(value) &&
    typeof value.name === 'string' &&
    typeof value.url === 'string' &&
    typeof value.intervalSec === 'number' &&
    typeof value.timeoutMs === 'number' &&
    typeof value.allowPrivateHosts === 'boolean' &&
    (value.expectedKeyword === undefined || typeof value.expectedKeyword === 'string');
}

export async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  monitorManager: SiteMonitorManager,
  serverHost: string,
  serverPort: number,
): Promise<boolean> {
  const parsed = new URL(req.url ?? '/', `http://${serverHost}:${serverPort}`);
  if (!parsed.pathname.startsWith('/api/')) return false;

  if ((req.method === 'POST' || req.method === 'DELETE') && !isAllowedOrigin(req.headers.origin, serverHost, serverPort)) {
    sendJson(res, 403, { error: 'Origin is not allowed', code: 'CSRF_BLOCKED' });
    return true;
  }

  if (parsed.pathname === '/api/db' || parsed.pathname.startsWith('/api/db/')) {
    return handleDbApiRequest(req, res, monitorManager, parsed);
  }

  try {
    if (req.method === 'GET' && parsed.pathname === '/api/health') {
      sendJson(res, 200, { ok: true, service: 'site-pulse' });
      return true;
    }

    if (!parsed.pathname.startsWith('/api/monitors')) {
      sendJson(res, 404, { error: 'Not found', code: 'NOT_FOUND' });
      return true;
    }

    if (req.method === 'GET' && parsed.pathname === '/api/monitors') {
      sendJson(res, 200, monitorManager.listMonitors());
      return true;
    }

    if (req.method === 'GET' && parsed.pathname === '/api/monitors/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();
      res.write(': connected\n\n');
      let cleaned = false;
      const heartbeat = setInterval(() => {
        if (!res.writableEnded) res.write(': keepalive\n\n');
      }, 15000);
      heartbeat.unref();
      const cleanup = monitorManager.subscribe((event) => {
        if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
      });
      const closeSubscription = (): void => {
        if (cleaned) return;
        cleaned = true;
        clearInterval(heartbeat);
        cleanup();
      };
      req.on('close', closeSubscription);
      res.on('close', closeSubscription);
      return true;
    }

    if (req.method === 'POST' && parsed.pathname === '/api/monitors') {
      const body = await readJson(req);
      if (!validMonitorTarget(body)) {
        throw new MonitorError('BAD_REQUEST', 'A site name, URL, interval, timeout, and privacy setting are required');
      }
      sendJson(res, 201, await monitorManager.addTarget(body));
      return true;
    }

    if (req.method === 'POST' && parsed.pathname === '/api/monitors/check-all') {
      sendJson(res, 200, await monitorManager.checkAll());
      return true;
    }

    if (req.method === 'POST' && parsed.pathname === '/api/monitors/interval') {
      const body = await readJson(req);
      const intervalSec = isRecord(body) && typeof body.intervalSec === 'number' ? body.intervalSec : Number.NaN;
      sendJson(res, 200, monitorManager.updateAllIntervals(intervalSec));
      return true;
    }

    if (req.method === 'POST' && parsed.pathname === '/api/monitors/screenshots/refresh') {
      sendJson(res, 200, monitorManager.refreshAllScreenshots());
      return true;
    }

    const match = parsed.pathname.match(/^\/api\/monitors\/([^/]+)(?:\/(check|toggle|interval|snapshot|screenshot|logs))?$/);
    if (!match) {
      sendJson(res, 404, { error: 'Monitor endpoint not found', code: 'NOT_FOUND' });
      return true;
    }

    const id = decodeURIComponent(match[1] ?? '');
    const action = match[2];

    if (req.method === 'GET' && action === 'logs') {
      const fromRaw = parsed.searchParams.get('from') ?? undefined;
      const toRaw = parsed.searchParams.get('to') ?? undefined;
      const statusRaw = parsed.searchParams.get('status') ?? 'all';
      const allowedStatuses = new Set<MonitorLogStatusFilter>(['all', 'down', 'ok', '4xx', '5xx', 'err']);
      if (!allowedStatuses.has(statusRaw as MonitorLogStatusFilter)) {
        throw new MonitorError('BAD_REQUEST', 'status must be one of all, down, ok, 4xx, 5xx, err');
      }
      const parseIsoParam = (label: string, value: string | undefined): string | undefined => {
        if (!value) return undefined;
        const parsedDate = new Date(value);
        if (Number.isNaN(parsedDate.getTime())) throw new MonitorError('BAD_REQUEST', `${label} must be a valid ISO timestamp`);
        return parsedDate.toISOString();
      };
      const from = parseIsoParam('from', fromRaw);
      const to = parseIsoParam('to', toRaw);
      const limitParam = parsed.searchParams.get('limit');
      const offsetParam = parsed.searchParams.get('offset');
      const limit = limitParam ? Number(limitParam) : 200;
      const offset = offsetParam ? Number(offsetParam) : 0;
      if (!Number.isFinite(limit) || limit < 1 || limit > 2000) {
        throw new MonitorError('BAD_REQUEST', 'limit must be between 1 and 2000');
      }
      if (!Number.isFinite(offset) || offset < 0) {
        throw new MonitorError('BAD_REQUEST', 'offset must be 0 or greater');
      }
      const result = monitorManager.queryLogs(id, {
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        status: statusRaw as MonitorLogStatusFilter,
        limit,
        offset,
      });
      if (!result) sendJson(res, 404, { error: 'Monitor not found', code: 'NOT_FOUND' });
      else sendJson(res, 200, result);
      return true;
    }

    if (req.method === 'POST' && action === 'screenshot') {
      const updated = await monitorManager.refreshScreenshot(id);
      if (!updated) sendJson(res, 404, { error: 'Monitor not found', code: 'NOT_FOUND' });
      else sendJson(res, 200, updated);
      return true;
    }

    if (req.method === 'GET' && action === 'screenshot') {
      const shot = monitorManager.getScreenshot(id);
      if (!shot) {
        sendJson(res, 404, { error: 'Monitor screenshot not found', code: 'NOT_FOUND' });
      } else {
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(shot.png);
      }
      return true;
    }

    if (req.method === 'GET' && action === 'snapshot') {
      const snapshot = monitorManager.getSnapshot(id);
      if (snapshot === undefined) {
        sendJson(res, 404, { error: 'Monitor snapshot not found', code: 'NOT_FOUND' });
      } else {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src * data:;",
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(snapshot);
      }
      return true;
    }

    if (req.method === 'POST' && action === 'check') {
      sendJson(res, 200, { check: await monitorManager.checkOne(id) });
      return true;
    }

    if (req.method === 'POST' && action === 'toggle') {
      const target = monitorManager.toggleTarget(id);
      if (!target) sendJson(res, 404, { error: 'Monitor not found', code: 'NOT_FOUND' });
      else sendJson(res, 200, { target });
      return true;
    }

    if (req.method === 'POST' && action === 'interval') {
      const body = await readJson(req);
      const intervalSec = isRecord(body) && typeof body.intervalSec === 'number' ? body.intervalSec : Number.NaN;
      const target = monitorManager.updateInterval(id, intervalSec);
      if (!target) sendJson(res, 404, { error: 'Monitor not found', code: 'NOT_FOUND' });
      else sendJson(res, 200, { target });
      return true;
    }

    if (req.method === 'DELETE' && action === undefined) {
      const deleted = await monitorManager.removeTarget(id);
      if (!deleted) sendJson(res, 404, { error: 'Monitor not found', code: 'NOT_FOUND' });
      else sendJson(res, 200, { deleted: true, id });
      return true;
    }

    sendJson(res, 405, { error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' });
    return true;
  } catch (error) {
    const status = error instanceof MonitorError
      ? (error.code === 'NOT_FOUND' ? 404 : error.code === 'CONFLICT' ? 409 : 400)
      : 500;
    if (!res.headersSent) {
      sendJson(res, status, {
        error: error instanceof Error ? error.message : String(error),
        code: error instanceof MonitorError ? error.code : 'INTERNAL_ERROR',
      });
    } else if (!res.writableEnded) {
      res.end();
    }
    return true;
  }
}
