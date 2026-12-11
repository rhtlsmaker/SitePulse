import type { IncomingMessage, ServerResponse } from 'node:http';
import { DbViewerError, type DbInspector } from '../db/inspector.js';
import type { SiteMonitorManager } from '../monitor/index.js';
import type { DbCell, DbColumnFilter } from '../types/db.js';
import { sendJson } from './api.js';

const CSV_BOM = '\uFEFF';
const CSV_ROW_LIMIT_NOTE = 'read-only export';

function badRequest(message: string): never {
  throw new DbViewerError('BAD_REQUEST', message);
}

function parseLimit(raw: string | null, fallback: number, max: number): number {
  if (raw === null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 1) badRequest('limit must be a positive number');
  return Math.min(max, Math.trunc(value));
}

function parseOffset(raw: string | null): number {
  if (raw === null || raw === '') return 0;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) badRequest('offset must be zero or greater');
  return Math.trunc(value);
}

function parseDir(raw: string | null): 'asc' | 'desc' {
  if (raw === null || raw === '') return 'desc';
  if (raw === 'asc' || raw === 'desc') return raw;
  return badRequest('dir must be asc or desc');
}

function parseFilters(raw: string | null): DbColumnFilter[] {
  if (raw === null || raw === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    throw new DbViewerError('BAD_REQUEST', `filters must be JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!Array.isArray(parsed)) badRequest('filters must be a JSON array');
  if (parsed.length > 64) badRequest('Too many filters (max 64)');
  return parsed as DbColumnFilter[];
}

function rowQueryFrom(parsed: URL): {
  limit: number;
  offset: number;
  orderDir: 'asc' | 'desc';
  orderBy?: string;
  search?: string;
  filters: DbColumnFilter[];
} {
  const orderBy = parsed.searchParams.get('order');
  const search = parsed.searchParams.get('q');
  return {
    limit: parseLimit(parsed.searchParams.get('limit'), 100, 1_000),
    offset: parseOffset(parsed.searchParams.get('offset')),
    orderDir: parseDir(parsed.searchParams.get('dir')),
    ...(orderBy ? { orderBy } : {}),
    ...(search ? { search } : {}),
    filters: parseFilters(parsed.searchParams.get('filters')),
  };
}

function csvCell(cell: DbCell): string {
  if (cell.v === null || cell.v === undefined) return '';
  const text = String(cell.v);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvDocument(columns: string[], rows: DbCell[][]): string {
  const lines: string[] = [columns.map((name) => csvCell({ v: name, t: 'text' })).join(',')];
  for (const row of rows) lines.push(row.map(csvCell).join(','));
  return `${CSV_BOM}${lines.join('\r\n')}\r\n`;
}

function safeFileName(name: string): string {
  const base = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '');
  return base.length > 0 ? base : 'table';
}

function statusForError(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof DbViewerError) {
    const status = error.code === 'NOT_FOUND' ? 404 : error.code === 'QUERY_FAILED' ? 400 : 400;
    return { status, code: error.code, message: error.message };
  }
  return { status: 500, code: 'INTERNAL_ERROR', message: error instanceof Error ? error.message : String(error) };
}

/**
 * Read-only database viewer endpoints. Registered under `/api/db`.
 *
 * Every route is either a GET or a `POST /api/db/query` that is rejected unless
 * the caller passed the existing Origin/CSRF check in `handleApiRequest`.
 */
export async function handleDbApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  monitorManager: SiteMonitorManager,
  parsed: URL,
): Promise<boolean> {
  const method = req.method ?? 'GET';
  const pathname = parsed.pathname;

  try {
    const inspector: DbInspector = monitorManager.getDbInspector();

    if (pathname === '/api/db' && method === 'GET') {
      sendJson(res, 200, inspector.info());
      return true;
    }

    if (pathname === '/api/db/query') {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'Use POST for the SQL console', code: 'METHOD_NOT_ALLOWED' });
        return true;
      }
      const body = await readJsonBody(req);
      if (typeof body !== 'object' || body === null) badRequest('A JSON body with a "sql" field is required');
      const record = body as Record<string, unknown>;
      const sql = typeof record.sql === 'string' ? record.sql : badRequest('"sql" must be a string');
      const limit = typeof record.limit === 'number' && Number.isFinite(record.limit)
        ? Math.trunc(record.limit)
        : 500;
      sendJson(res, 200, inspector.query(sql, limit));
      return true;
    }

    const match = pathname.match(/^\/api\/db\/tables\/([^/]+)(?:\/(schema|rows|export\.csv)(?:\/(\d+))?)?$/);
    if (!match) {
      sendJson(res, 404, { error: 'Unknown database endpoint', code: 'NOT_FOUND' });
      return true;
    }
    if (method !== 'GET') {
      sendJson(res, 405, { error: 'The database viewer is read-only', code: 'METHOD_NOT_ALLOWED' });
      return true;
    }

    const table = decodeURIComponent(match[1] ?? '');
    const action = match[2];
    const rowIdRaw = match[3];

    if (action === undefined) {
      sendJson(res, 200, {
        table,
        schema: inspector.schema(table),
        rows: inspector.rowsPage(table, rowQueryFrom(parsed)),
      });
      return true;
    }

    if (action === 'schema') {
      sendJson(res, 200, inspector.schema(table));
      return true;
    }

    if (action === 'rows' && rowIdRaw !== undefined) {
      const rowId = Number(rowIdRaw);
      if (!Number.isSafeInteger(rowId)) badRequest('rowid must be an integer');
      sendJson(res, 200, inspector.rowById(table, rowId));
      return true;
    }

    if (action === 'rows') {
      sendJson(res, 200, inspector.rowsPage(table, rowQueryFrom(parsed)));
      return true;
    }

    if (action === 'export.csv') {
      const exported = inspector.exportRows(table, rowQueryFrom(parsed));
      const csv = csvDocument(
        exported.columns.map((column) => column.name),
        exported.rows,
      );
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${safeFileName(table)}-${stamp}.csv"`,
        'X-SitePulse-Export': CSV_ROW_LIMIT_NOTE,
        'Cache-Control': 'no-store',
      });
      res.end(csv);
      return true;
    }

    sendJson(res, 404, { error: 'Unknown database endpoint', code: 'NOT_FOUND' });
    return true;
  } catch (error) {
    const { status, code, message } = statusForError(error);
    if (!res.headersSent) sendJson(res, status, { error: message, code });
    else if (!res.writableEnded) res.end();
    return true;
  }
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    total += buffer.byteLength;
    if (total > 65_536) throw new DbViewerError('BAD_REQUEST', 'Request body is too large');
    chunks.push(buffer);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch (error) {
    throw new DbViewerError('BAD_REQUEST', `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}
