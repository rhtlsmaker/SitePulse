import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DbInspector, DbViewerError } from '../../src/db/inspector.js';
import { MonitorStore } from '../../src/monitor/store.js';
import type { MonitorCheckRecord, MonitorTarget } from '../../src/types/monitor.js';
import { startUiServer } from '../../src/ui/index.js';

let tempDir = '';
let dbPath = '';
let store: MonitorStore | undefined;

const TARGET_ID = 'target-1';

function makeTarget(): MonitorTarget {
  return {
    id: TARGET_ID,
    name: '테스트 사이트',
    url: 'https://example.test/',
    intervalSec: 30,
    timeoutMs: 5000,
    allowPrivateHosts: false,
    paused: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeCheck(index: number, overrides: Partial<MonitorCheckRecord> = {}): MonitorCheckRecord {
  const healthy = overrides.healthy ?? true;
  return {
    id: `check-${String(index).padStart(3, '0')}`,
    targetId: TARGET_ID,
    checkedAt: `2026-01-01T00:${String(index % 60).padStart(2, '0')}:00.000Z`,
    statusCode: healthy ? 200 : 500,
    healthy,
    durationMs: 100 + index,
    finalUrl: 'https://example.test/',
    title: `Title ${index}`,
    bodyBytes: 1024,
    frameBlocked: false,
    ...overrides,
  };
}

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'site-pulse-dbviewer-'));
  dbPath = join(tempDir, 'viewer.sqlite');
  store = new MonitorStore(dbPath);
  store.addTarget(makeTarget());
  for (let index = 0; index < 25; index += 1) {
    store.saveCheck(makeCheck(index, { healthy: index % 5 !== 0 }));
  }
  store.saveSnapshot(TARGET_ID, '<html></html>', '2026-01-01T00:00:00.000Z');
  store.saveScreenshot(TARGET_ID, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]), '2026-01-01T00:00:00.000Z');
});

afterEach(async () => {
  store?.close();
  store = undefined;
  await rm(tempDir, { recursive: true, force: true });
});

function inspector(): DbInspector {
  if (!store) throw new Error('store is not open');
  return store.createInspector();
}

describe('DbInspector metadata', () => {
  it('reports file, page and table facts', () => {
    const info = inspector().info();
    expect(info.readOnly).toBe(true);
    expect(info.onDisk).toBe(true);
    expect(info.fileSizeBytes).toBeGreaterThan(0);
    expect(info.pageSize).toBeGreaterThan(0);
    expect(info.journalMode).toBe('delete');
    expect(info.tables.map((table) => table.name).sort()).toEqual([
      'monitor_checks',
      'monitor_screenshots',
      'monitor_snapshots',
      'monitor_targets',
    ]);
    const checks = info.tables.find((table) => table.name === 'monitor_checks');
    expect(checks?.rowCount).toBe(25);
    expect(checks?.rowCountExact).toBe(true);
    expect(info.totalRows).toBe(28);
    expect(info.sqliteVersion.length).toBeGreaterThan(0);
  });
});

describe('DbInspector table browsing', () => {
  it('pages rows newest-first with row identifiers', () => {
    const page = inspector().rowsPage('monitor_checks', { limit: 10, offset: 0 });
    expect(page.total).toBe(25);
    expect(page.rows).toHaveLength(10);
    expect(page.columns.map((column) => column.name)).toContain('checked_at');
    expect(page.rowIds.every((id) => typeof id === 'number')).toBe(true);
    expect(page.rows[0]?.[0]?.v).toBe('check-024');
  });

  it('sorts by a validated column and ignores unknown ones', () => {
    const sorted = inspector().rowsPage('monitor_checks', { limit: 3, orderBy: 'checked_at', orderDir: 'asc' });
    expect(sorted.orderBy).toBe('checked_at');
    expect(sorted.rows[0]?.[0]?.v).toBe('check-000');

    // An unknown sort column must not reach the SQL text.
    const rejected = inspector().rowsPage('monitor_checks', { limit: 3, orderBy: 'checked_at; DROP TABLE monitor_checks' });
    expect(rejected.orderBy).toBeNull();
  });

  it('searches case-insensitively across columns', () => {
    const hit = inspector().rowsPage('monitor_checks', { limit: 50, search: 'CHECK-007' });
    expect(hit.total).toBe(1);
    expect(hit.rows[0]?.[0]?.v).toBe('check-007');

    // A literal percent must not act as a wildcard.
    const literal = inspector().rowsPage('monitor_checks', { limit: 50, search: '%' });
    expect(literal.total).toBe(0);
  });

  it('summarizes BLOB columns instead of returning bytes', () => {
    const page = inspector().rowsPage('monitor_screenshots', { limit: 5 });
    const blobCell = page.rows[0]?.find((cell) => cell.t === 'blob');
    expect(blobCell?.v).toBe('BLOB 6 B');
    expect(blobCell?.n).toBe(6);
  });

  it('reads one row with its untruncated text', () => {
    const long = 'x'.repeat(1200);
    store?.saveCheck(makeCheck(99, { previewText: long }));
    const page = inspector().rowsPage('monitor_checks', { limit: 1, search: 'Title 99' });
    const rowId = page.rowIds[0];
    expect(typeof rowId).toBe('number');

    // The grid keeps only a 512-char prefix but reports the true length.
    const gridCell = page.rows[0]?.find((cell) => cell.truncated);
    expect(gridCell?.n).toBe(1200);
    expect(String(gridCell?.v)).toHaveLength(512);

    // The detail read returns the whole value instead.
    const detail = inspector().rowById('monitor_checks', rowId as number);
    const full = detail.row?.find((cell) => cell.v === long);
    expect(full?.v).toBe(long);
    expect(full?.truncated).toBeUndefined();
  });

  it('describes schema, indexes and foreign keys', () => {
    const schema = inspector().schema('monitor_checks');
    expect(schema.sql).toContain('CREATE TABLE monitor_checks');
    expect(schema.columns).toHaveLength(15);
    expect(schema.columns[0]?.name).toBe('id');
    expect(schema.columns[0]?.primaryKey).toBe(true);

    const origins = schema.indexes.map((index) => index.origin);
    expect(origins).toContain('pk');
    expect(origins).toContain('c');
    const explicit = schema.indexes.find((index) => index.name === 'monitor_checks_target_time');
    expect(explicit?.columns).toEqual(['target_id', 'checked_at']);

    expect(schema.foreignKeys).toEqual([
      { from: 'target_id', table: 'monitor_targets', to: 'id', onUpdate: 'NO ACTION', onDelete: 'CASCADE' },
    ]);
  });

  it('rejects unknown tables', () => {
    expect(() => inspector().rowsPage('missing_table')).toThrow(DbViewerError);
    expect(() => inspector().schema('missing_table')).toThrow(/Unknown table/);
  });
});

describe('DbInspector per-column filters', () => {
  it('filters text columns with every text operator', () => {
    const inspectorInstance = inspector();

    const contains = inspectorInstance.rowsPage('monitor_checks', {
      limit: 50,
      filters: [{ column: 'id', op: 'contains', value: 'check-00' }],
    });
    expect(contains.total).toBe(10);

    const equals = inspectorInstance.rowsPage('monitor_checks', {
      limit: 50,
      filters: [{ column: 'id', op: 'equals', value: 'check-007' }],
    });
    expect(equals.total).toBe(1);
    expect(equals.rows[0]?.[0]?.v).toBe('check-007');

    const notEquals = inspectorInstance.rowsPage('monitor_checks', {
      limit: 50,
      filters: [{ column: 'id', op: 'notEquals', value: 'check-007' }],
    });
    expect(notEquals.total).toBe(24);

    const startsWith = inspectorInstance.rowsPage('monitor_checks', {
      limit: 50,
      filters: [{ column: 'title', op: 'startsWith', value: 'Title 2' }],
    });
    expect(startsWith.total).toBe(6); // Title 2, 20..24

    const notContains = inspectorInstance.rowsPage('monitor_checks', {
      limit: 50,
      filters: [{ column: 'id', op: 'notContains', value: 'check-02' }],
    });
    expect(notContains.total).toBe(20); // excludes check-020..check-024

    const isNull = inspectorInstance.rowsPage('monitor_checks', {
      limit: 50,
      filters: [{ column: 'error', op: 'isNull' }],
    });
    expect(isNull.total).toBe(25);

    const isNotNull = inspectorInstance.rowsPage('monitor_checks', {
      limit: 50,
      filters: [{ column: 'preview_text', op: 'isNotNull' }],
    });
    expect(isNotNull.total).toBe(0);
  });

  it('filters numeric columns with comparison operators', () => {
    const inspectorInstance = inspector();

    const gt = inspectorInstance.rowsPage('monitor_checks', {
      limit: 50,
      filters: [{ column: 'duration_ms', op: 'gt', value: '120' }],
    });
    expect(gt.total).toBe(4); // 121,122,123,124

    const equals = inspectorInstance.rowsPage('monitor_checks', {
      limit: 50,
      filters: [{ column: 'duration_ms', op: 'equals', value: '100' }],
    });
    expect(equals.total).toBe(1);

    const between = inspectorInstance.rowsPage('monitor_checks', {
      limit: 50,
      filters: [{ column: 'duration_ms', op: 'between', value: '110', value2: '115' }],
    });
    expect(between.total).toBe(6);

    const unhealthy = inspectorInstance.rowsPage('monitor_checks', {
      limit: 50,
      filters: [{ column: 'healthy', op: 'equals', value: '0' }],
    });
    expect(unhealthy.total).toBe(5);
  });

  it('filters a timestamp column down to the second', () => {
    const inspectorInstance = inspector();

    const between = inspectorInstance.rowsPage('monitor_checks', {
      limit: 50,
      filters: [{
        column: 'checked_at',
        op: 'between',
        value: '2026-01-01T00:05:00.000Z',
        value2: '2026-01-01T00:10:00.000Z',
        isDate: true,
      }],
    });
    expect(between.total).toBe(6); // 00:05 .. 00:10

    // A single bound becomes an "at or after" filter.
    const after = inspectorInstance.rowsPage('monitor_checks', {
      limit: 50,
      filters: [{ column: 'checked_at', op: 'gte', value: '2026-01-01T00:20:00.000Z', isDate: true }],
    });
    expect(after.total).toBe(5);

    // Local-time inputs are normalized to UTC before comparison.
    const offsetInput = inspectorInstance.rowsPage('monitor_checks', {
      limit: 50,
      filters: [{ column: 'checked_at', op: 'gte', value: new Date('2026-01-01T09:20:00+09:00').toISOString(), isDate: true }],
    });
    expect(offsetInput.total).toBe(5);
  });

  it('rejects invalid timestamps and non-numeric numbers', () => {
    expect(() => inspector().rowsPage('monitor_checks', {
      limit: 5,
      filters: [{ column: 'checked_at', op: 'gte', value: 'not-a-date', isDate: true }],
    })).toThrow(/valid date/);

    expect(() => inspector().rowsPage('monitor_checks', {
      limit: 5,
      filters: [{ column: 'duration_ms', op: 'gt', value: 'abc' }],
    })).toThrow(/needs a number/);
  });

  it('ANDs several filters and the global search together', () => {
    const inspectorInstance = inspector();

    const combined = inspectorInstance.rowsPage('monitor_checks', {
      limit: 50,
      filters: [
        { column: 'duration_ms', op: 'gte', value: '110' },
        { column: 'healthy', op: 'equals', value: '1' },
      ],
    });
    // duration >= 110 => index >= 10 (15 rows); healthy=false at 10,15,20 => 12 remain
    expect(combined.total).toBe(12);

    const withSearch = inspectorInstance.rowsPage('monitor_checks', {
      limit: 50,
      search: 'check-01',
      filters: [{ column: 'healthy', op: 'equals', value: '0' }],
    });
    expect(withSearch.total).toBe(2); // check-010 and check-015 are unhealthy
  });

  it('rejects unknown columns, bad operators and blob filters', () => {
    expect(() => inspector().rowsPage('monitor_checks', {
      limit: 5,
      filters: [{ column: 'nope', op: 'equals', value: '1' }],
    })).toThrow(/Unknown column/);

    expect(() => inspector().rowsPage('monitor_checks', {
      limit: 5,
      filters: [{ column: 'id', op: 'dropTable' as unknown as 'equals', value: '1' }],
    })).toThrow(/Unsupported filter operator/);

    expect(() => inspector().rowsPage('monitor_screenshots', {
      limit: 5,
      filters: [{ column: 'png', op: 'contains', value: 'x' }],
    })).toThrow(/binary data/);

    expect(() => inspector().rowsPage('monitor_checks', {
      limit: 5,
      filters: [{ column: 'id', op: 'equals' }],
    })).toThrow(/needs a value/);
  });

  it('keeps filters working with paging and export', () => {
    const filtered = { column: 'healthy', op: 'equals' as const, value: '1' };

    const page1 = inspector().rowsPage('monitor_checks', { limit: 5, offset: 0, filters: [filtered] });
    const page2 = inspector().rowsPage('monitor_checks', { limit: 5, offset: 5, filters: [filtered] });
    expect(page1.total).toBe(20);
    expect(page1.rows).toHaveLength(5);
    expect(page1.rows[0]?.[0]?.v).not.toBe(page2.rows[0]?.[0]?.v);

    const exported = inspector().exportRows('monitor_checks', { filters: [filtered] });
    expect(exported.rows).toHaveLength(20);
  });
});

describe('DbInspector read-only SQL console', () => {
  it('runs SELECT and PRAGMA statements', () => {
    const result = inspector().query('SELECT COUNT(*) AS n FROM monitor_checks');
    expect(result.rows[0]?.[0]?.v).toBe(25);

    const pragma = inspector().query('PRAGMA table_info(monitor_targets)');
    expect(pragma.rowCount).toBe(9);
  });

  it('keeps comment and literal text from breaking the statement check', () => {
    expect(() => inspector().query('SELECT 1 AS a -- ; DROP TABLE monitor_checks')).not.toThrow();
    expect(() => inspector().query("SELECT 'a;b' AS value")).not.toThrow();
    expect(() => inspector().query("SELECT 'DELETE' AS word")).not.toThrow();
  });

  it('rejects multi-statement input', () => {
    expect(() => inspector().query('SELECT 1; SELECT 2')).toThrow(/one statement/);
    expect(() => inspector().query('SELECT 1; DROP TABLE monitor_checks')).toThrow(/one statement/);
  });

  it('rejects statements that cannot be proven read-only', () => {
    const inspectorInstance = inspector();
    for (const sql of [
      'DELETE FROM monitor_checks',
      'UPDATE monitor_targets SET name = "hacked"',
      'DROP TABLE monitor_checks',
      'CREATE TABLE evil (id INTEGER)',
      "ATTACH DATABASE 'evil.db' AS evil",
      'INSERT INTO monitor_targets VALUES (1)',
    ]) {
      expect(() => inspectorInstance.query(sql)).toThrow(DbViewerError);
    }
    // A write hidden behind a CTE is stopped by PRAGMA query_only.
    expect(() => inspectorInstance.query('WITH x AS (SELECT 1) DELETE FROM monitor_checks')).toThrow(/readonly/i);
    expect(inspectorInstance.query('SELECT COUNT(*) AS n FROM monitor_checks').rows[0]?.[0]?.v).toBe(25);
  });

  it('restores write access to the connection after a query', () => {
    expect(() => inspector().query('DELETE FROM monitor_checks')).toThrow();
    // The monitoring writer must still work after the guard was toggled.
    expect(() => store?.saveCheck(makeCheck(30))).not.toThrow();
    expect(inspector().rowsPage('monitor_checks', { limit: 1 }).total).toBe(26);
  });

  it('caps wide result sets', () => {
    const capped = inspector().query('SELECT * FROM monitor_checks', 5);
    expect(capped.rows).toHaveLength(5);
    expect(capped.truncated).toBe(true);
    expect(capped.rowCount).toBe(5);
  });

  it('reports syntax errors as query failures', () => {
    expect(() => inspector().query('SELECT FROM WHERE')).toThrow(/QUERY_FAILED|near/);
  });
});

describe('DB viewer HTTP API', () => {
  it('serves read-only inspection endpoints and blocks writes', async () => {
    const staticDir = join(tempDir, 'web');
    await mkdir(staticDir, { recursive: true });
    await writeFile(join(staticDir, 'index.html'), '<div id="root"></div>');
    const server = await startUiServer({ host: '127.0.0.1', port: 0, dbPath, staticDir });
    try {
      const base = server.url;

      const infoResponse = await fetch(`${base}/api/db`);
      expect(infoResponse.status).toBe(200);
      const info = (await infoResponse.json()) as {
        tables: Array<{ name: string; rowCount: number }>;
        readOnly: boolean;
        totalRows: number;
      };
      expect(info.readOnly).toBe(true);
      expect(info.totalRows).toBe(28);
      expect(info.tables.map((table) => table.name)).toContain('monitor_checks');

      const rowsResponse = await fetch(`${base}/api/db/tables/monitor_checks/rows?limit=5&offset=5&dir=asc&order=checked_at`);
      const rows = (await rowsResponse.json()) as { total: number; rows: unknown[]; rowIds: number[]; orderBy: string };
      expect(rowsResponse.status).toBe(200);
      expect(rows.total).toBe(25);
      expect(rows.rows).toHaveLength(5);
      expect(rows.orderBy).toBe('checked_at');
      expect(rows.rowIds).toHaveLength(5);

      const schemaResponse = await fetch(`${base}/api/db/tables/monitor_checks/schema`);
      expect(schemaResponse.status).toBe(200);
      expect(((await schemaResponse.json()) as { sql: string }).sql).toContain('CREATE TABLE');

      const detailResponse = await fetch(`${base}/api/db/tables/monitor_checks/rows/${rows.rowIds[0]}`);
      expect(detailResponse.status).toBe(200);

      const csvResponse = await fetch(`${base}/api/db/tables/monitor_targets/export.csv`);
      expect(csvResponse.status).toBe(200);
      expect(csvResponse.headers.get('content-type')).toContain('text/csv');
      expect(csvResponse.headers.get('content-disposition')).toContain('attachment');
      const csvBytes = Buffer.from(await csvResponse.arrayBuffer());
      expect([...csvBytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      expect(csvBytes.toString('utf8')).toContain('테스트 사이트');

      const queryResponse = await fetch(`${base}/api/db/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({ sql: 'SELECT COUNT(*) AS n FROM monitor_checks' }),
      });
      expect(queryResponse.status).toBe(200);
      const queryBody = (await queryResponse.json()) as { rows: Array<Array<{ v: number }>> };
      expect(queryBody.rows[0]?.[0]?.v).toBe(25);

      const writeResponse = await fetch(`${base}/api/db/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({ sql: 'DELETE FROM monitor_checks' }),
      });
      expect(writeResponse.status).toBe(400);
      expect(((await writeResponse.json()) as { code: string }).code).toBe('BAD_REQUEST');

      const crossOrigin = await fetch(`${base}/api/db/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' },
        body: JSON.stringify({ sql: 'SELECT 1' }),
      });
      expect(crossOrigin.status).toBe(403);

      expect((await fetch(`${base}/api/db/tables/does_not_exist/rows`)).status).toBe(404);
      expect((await fetch(`${base}/api/db/tables/monitor_checks/rows`, { method: 'DELETE' })).status).toBe(405);
      expect((await fetch(`${base}/api/db/query`)).status).toBe(405);

      // Per-column filters travel as a JSON query parameter.
      const filterParam = encodeURIComponent(JSON.stringify([{ column: 'healthy', op: 'equals', value: '0' }]));
      const filteredResponse = await fetch(`${base}/api/db/tables/monitor_checks/rows?limit=10&filters=${filterParam}`);
      expect(filteredResponse.status).toBe(200);
      const filtered = (await filteredResponse.json()) as { total: number; filters: unknown[] };
      expect(filtered.total).toBe(5);
      expect(filtered.filters).toHaveLength(1);

      const dateParam = encodeURIComponent(JSON.stringify([{
        column: 'checked_at',
        op: 'between',
        value: '2026-01-01T00:05:00.000Z',
        value2: '2026-01-01T00:10:00.000Z',
        isDate: true,
      }]));
      const dateFiltered = (await (await fetch(`${base}/api/db/tables/monitor_checks/rows?filters=${dateParam}`)).json()) as { total: number };
      expect(dateFiltered.total).toBe(6);

      const badFilter = await fetch(`${base}/api/db/tables/monitor_checks/rows?filters=${encodeURIComponent('{oops')}`);
      expect(badFilter.status).toBe(400);
      expect(((await badFilter.json()) as { code: string }).code).toBe('BAD_REQUEST');

      const unknownColumn = await fetch(
        `${base}/api/db/tables/monitor_checks/rows?filters=${encodeURIComponent(JSON.stringify([{ column: 'nope', op: 'equals', value: '1' }]))}`,
      );
      expect(unknownColumn.status).toBe(400);

      // Filtered CSV export must apply the same predicate.
      const filteredCsv = await fetch(`${base}/api/db/tables/monitor_checks/export.csv?filters=${filterParam}`);
      expect(filteredCsv.status).toBe(200);
      const filteredCsvText = Buffer.from(await filteredCsv.arrayBuffer()).toString('utf8');
      expect(filteredCsvText.trim().split(/\r?\n/)).toHaveLength(6); // header + 5 unhealthy rows

      // Nothing above may have written to the monitored tables.
      const after = (await (await fetch(`${base}/api/db/tables/monitor_checks/rows?limit=1`)).json()) as { total: number };
      expect(after.total).toBe(25);
    } finally {
      await server.close();
    }
  });
});
