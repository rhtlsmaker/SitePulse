import { existsSync, statSync } from 'node:fs';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type {
  DbCell,
  DbColumn,
  DbColumnFilter,
  DbFilterOp,
  DbForeignKeyInfo,
  DbIndexInfo,
  DbInfo,
  DbQueryResponse,
  DbRowResponse,
  DbRowsQuery,
  DbRowsResponse,
  DbSchemaResponse,
  DbTableInfo,
} from '../types/db.js';

/** Longest TEXT prefix kept for a grid cell. Full values are fetched per row. */
const GRID_CELL_CHARS = 512;
/** Longest TEXT prefix kept for a single-row (detail) read. */
const DETAIL_CELL_CHARS = 200_000;
/** Hard ceiling for the ad-hoc SQL console. */
const MAX_QUERY_ROWS = 5_000;
/** Hard ceiling for a CSV export. */
const MAX_EXPORT_ROWS = 200_000;
/** Row counts are cached briefly so the table list stays cheap to poll. */
const COUNT_CACHE_TTL_MS = 4_000;

const BLOB_KINDS = new Set(['blob']);

export class DbViewerError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'DbViewerError';
    this.code = code;
  }
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function identPath(prefix: string, name: string): string {
  return `${prefix}(${quoteIdent(name)})`;
}

function toInteger(value: SQLOutputValue | undefined, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string') {
    const parsed = Number.parseInt(value, 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function toText(value: SQLOutputValue | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  return null;
}

/**
 * Convert one stored value into a JSON-safe cell. BLOBs become a summary rather
 * than raw bytes so a screenshot table cannot bloat the response.
 */
function toCell(value: SQLOutputValue, maxChars: number): DbCell {
  if (value === null || value === undefined) return { v: null, t: 'null' };
  if (typeof value === 'number') {
    return { v: value, t: Number.isInteger(value) ? 'int' : 'real' };
  }
  if (typeof value === 'bigint') {
    return { v: value.toString(), t: 'int' };
  }
  if (typeof value === 'string') {
    if (value.length > maxChars) {
      return { v: value.slice(0, maxChars), t: 'text', n: value.length, truncated: true };
    }
    return { v: value, t: 'text' };
  }
  if (value instanceof Uint8Array) {
    return { v: `BLOB ${value.byteLength.toLocaleString('en-US')} B`, t: 'blob', n: value.byteLength };
  }
  return { v: String(value), t: 'text' };
}

function toCells(row: Record<string, SQLOutputValue>, maxChars: number): DbCell[] {
  const cells: DbCell[] = [];
  for (const key of Object.keys(row)) cells.push(toCell(row[key] as SQLOutputValue, maxChars));
  return cells;
}

/**
 * Remove string literals, identifiers and comments so statement/keyword checks
 * cannot be confused by content that merely looks like SQL syntax.
 */
function stripSqlNoise(sql: string): string {
  let out = '';
  let i = 0;
  const length = sql.length;
  while (i < length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      while (i < length && sql[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < length) {
        const current = sql[i];
        if (current === quote) {
          if (sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out += ' ';
      continue;
    }
    if (ch === '[') {
      while (i < length && sql[i] !== ']') i += 1;
      i += 1;
      out += ' ';
      continue;
    }
    out += ch ?? '';
    i += 1;
  }
  return out;
}

const READ_ONLY_KEYWORDS = new Set([
  'select',
  'with',
  'values',
  'pragma',
  'explain',
]);

/** Escape LIKE metacharacters so a literal `%` search stays literal. */
function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

const FILTER_OPS = new Set<DbFilterOp>([
  'contains',
  'notContains',
  'equals',
  'notEquals',
  'startsWith',
  'endsWith',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'isNull',
  'isNotNull',
]);

const TEXT_OPS = new Set<DbFilterOp>(['contains', 'notContains', 'equals', 'notEquals', 'startsWith', 'endsWith']);
const RANGE_OPS = new Set<DbFilterOp>(['gt', 'gte', 'lt', 'lte']);
const COMPARISON_SQL: Record<string, string> = {
  equals: '=',
  notEquals: '<>',
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
};

/** Escape a literal for use inside a LIKE pattern. */
function escapeLikeLiteral(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function isNumericColumn(column: DbColumn): boolean {
  return /INT|REAL|NUM|DOUBLE|FLOAT|DEC/i.test(column.type);
}

function isBlobColumn(column: DbColumn): boolean {
  return column.type.trim().toLowerCase() === 'blob';
}

/** Longest a single filter value may be, so a request cannot bloat the SQL. */
const MAX_FILTER_VALUE_CHARS = 4_000;
const MAX_FILTERS = 64;

export interface DbInspectorOptions {
  dbPath: string;
}

/**
 * Read-only inspector bound to the already-open monitoring connection.
 *
 * Reusing the live connection avoids a second handle fighting the monitor's
 * `journal_mode = DELETE` writer, and the ad-hoc SQL console is additionally
 * pinned with `PRAGMA query_only` for the duration of a single statement.
 */
export class DbInspector {
  private readonly db: DatabaseSync;
  private readonly dbPath: string;
  private readonly countCache = new Map<string, { at: number; count: number }>();
  private readonly rowidCache = new Map<string, boolean>();

  constructor(db: DatabaseSync, options: DbInspectorOptions) {
    this.db = db;
    this.dbPath = options.dbPath;
  }

  private rows(sql: string, ...params: Array<string | number | null>): Record<string, SQLOutputValue>[] {
    return this.db.prepare(sql).all(...params) as Record<string, SQLOutputValue>[];
  }

  private row(sql: string, ...params: Array<string | number | null>): Record<string, SQLOutputValue> | undefined {
    return this.db.prepare(sql).get(...params) as Record<string, SQLOutputValue> | undefined;
  }

  private pragma(name: string): string {
    const row = this.row(`PRAGMA ${name}`);
    if (!row) return '';
    const value = Object.values(row)[0];
    return value === null || value === undefined ? '' : String(value);
  }

  /** Every user table/view, with the DDL needed for the schema tab. */
  listObjects(): Array<{ name: string; type: 'table' | 'view'; sql: string | null }> {
    return this.rows(
      `SELECT name, type, sql FROM sqlite_master
        WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
        ORDER BY type = 'view', name COLLATE NOCASE`,
    ).map((row): { name: string; type: 'table' | 'view'; sql: string | null } => {
      const type = toText(row.type) === 'view' ? 'view' : 'table';
      return { name: toText(row.name) ?? '', type, sql: toText(row.sql) };
    }).filter((entry) => entry.name.length > 0);
  }

  private requireObject(name: string): { name: string; type: 'table' | 'view'; sql: string | null } {
    const target = this.listObjects().find((entry) => entry.name === name);
    if (!target) throw new DbViewerError('NOT_FOUND', `Unknown table or view: ${name}`);
    return target;
  }

  columns(table: string): DbColumn[] {
    return this.rows(`PRAGMA ${identPath('table_info', table)}`).map((row) => ({
      name: toText(row.name) ?? '',
      type: toText(row.type) ?? '',
      notNull: toInteger(row.notnull, 0) !== 0,
      primaryKey: toInteger(row.pk, 0) !== 0,
      defaultValue: toText(row.dflt_value),
    }));
  }

  private rowCount(name: string): { count: number; exact: boolean } {
    const cached = this.countCache.get(name);
    const now = Date.now();
    if (cached && now - cached.at < COUNT_CACHE_TTL_MS) return { count: cached.count, exact: true };
    try {
      const row = this.row(`SELECT COUNT(*) AS c FROM ${quoteIdent(name)}`);
      const count = toInteger(row?.c, 0);
      this.countCache.set(name, { at: now, count });
      return { count, exact: true };
    } catch {
      return { count: 0, exact: false };
    }
  }

  /** True when `SELECT rowid` is meaningful for this table. */
  private hasRowid(name: string): boolean {
    const cached = this.rowidCache.get(name);
    if (cached !== undefined) return cached;
    let supported = false;
    try {
      this.db.prepare(`SELECT rowid FROM ${quoteIdent(name)} LIMIT 0`).all();
      supported = true;
    } catch {
      supported = false;
    }
    this.rowidCache.set(name, supported);
    return supported;
  }

  private dbstatBytes(): Map<string, number> {
    const sizes = new Map<string, number>();
    try {
      for (const row of this.rows('SELECT name, SUM(pgsize) AS bytes FROM dbstat GROUP BY name')) {
        const name = toText(row.name);
        if (name) sizes.set(name, toInteger(row.bytes, 0));
      }
    } catch {
      // dbstat is optional; sizes simply stay unknown.
    }
    return sizes;
  }

  private indexNames(table: string): string[] {
    const indexes: string[] = [];
    try {
      for (const row of this.rows(`PRAGMA ${identPath('index_list', table)}`)) {
        const name = toText(row.name);
        if (name) indexes.push(name);
      }
    } catch {
      // A view or a virtual table simply has no indexes.
    }
    return indexes;
  }

  sidecarSizes(): Array<{ name: string; bytes: number }> {
    if (!this.onDisk()) return [];
    const sidecars: Array<{ name: string; bytes: number }> = [];
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const path = `${this.dbPath}${suffix}`;
      try {
        if (!existsSync(path)) continue;
        sidecars.push({ name: `${this.fileName()}${suffix}`, bytes: statSync(path).size });
      } catch {
        // Ignore unreadable sidecar files.
      }
    }
    return sidecars;
  }

  private onDisk(): boolean {
    return this.dbPath.length > 0 && this.dbPath !== ':memory:';
  }

  private fileName(): string {
    return this.dbPath.split(/[\\/]/).pop() ?? this.dbPath;
  }

  info(): DbInfo {
    const dbstat = this.dbstatBytes();
    const tables: DbTableInfo[] = [];
    let totalRows = 0;

    for (const object of this.listObjects()) {
      const { count, exact } = this.rowCount(object.name);
      totalRows += count;
      let indexBytes: number | null = null;
      if (dbstat.size > 0) {
        let sum = 0;
        for (const indexName of this.indexNames(object.name)) sum += dbstat.get(indexName) ?? 0;
        indexBytes = sum;
      }
      const ownBytes = dbstat.size > 0 ? dbstat.get(object.name) ?? 0 : null;
      tables.push({
        name: object.name,
        type: object.type,
        rowCount: count,
        rowCountExact: exact,
        bytes: ownBytes === null ? null : ownBytes + (indexBytes ?? 0),
        indexBytes,
        columnCount: this.columns(object.name).length,
      });
    }

    let fileSizeBytes = 0;
    if (this.onDisk()) {
      try {
        fileSizeBytes = statSync(this.dbPath).size;
      } catch {
        fileSizeBytes = 0;
      }
    }

    const info: DbInfo = {
      path: this.onDisk() ? this.dbPath : ':memory:',
      onDisk: this.onDisk(),
      fileSizeBytes,
      pageSize: toInteger(this.row('PRAGMA page_size')?.page_size, 0),
      pageCount: toInteger(this.row('PRAGMA page_count')?.page_count, 0),
      freelistCount: toInteger(this.row('PRAGMA freelist_count')?.freelist_count, 0),
      sqliteVersion: toText(this.row('SELECT sqlite_version() AS v')?.v) ?? '',
      journalMode: this.pragma('journal_mode'),
      encoding: this.pragma('encoding'),
      tables,
      totalRows,
      sidecars: this.sidecarSizes(),
      readOnly: true,
      generatedAt: new Date().toISOString(),
    };
    return info;
  }

  schema(table: string): DbSchemaResponse {
    const object = this.requireObject(table);
    const columns = this.columns(table);

    const indexes: DbIndexInfo[] = this.indexNames(table).map((name) => {
      let unique = false;
      let origin = 'c';
      let partial = false;
      const listRow = this.rows(`PRAGMA ${identPath('index_list', table)}`).find((row) => toText(row.name) === name);
      if (listRow) {
        unique = toInteger(listRow.unique, 0) !== 0;
        origin = toText(listRow.origin) ?? 'c';
        partial = toInteger(listRow.partial, 0) !== 0;
      }
      const indexColumns: string[] = [];
      try {
        for (const row of this.rows(`PRAGMA ${identPath('index_info', name)}`)) {
          const columnName = toText(row.name);
          if (columnName) indexColumns.push(columnName);
        }
      } catch {
        // Partial/expression indexes may not expose plain columns.
      }
      const sqlRow = this.row('SELECT sql FROM sqlite_master WHERE type = ? AND name = ?', 'index', name);
      return { name, unique, origin, partial, columns: indexColumns, sql: toText(sqlRow?.sql) };
    });

    const foreignKeys: DbForeignKeyInfo[] = this.rows(`PRAGMA ${identPath('foreign_key_list', table)}`).map((row) => ({
      from: toText(row.from) ?? '',
      table: toText(row.table) ?? '',
      to: toText(row.to),
      onUpdate: toText(row.on_update) ?? '',
      onDelete: toText(row.on_delete) ?? '',
    }));

    return {
      table,
      type: object.type,
      sql: object.sql,
      columns,
      indexes,
      foreignKeys,
      rowCount: this.rowCount(table).count,
      columnNames: columns.map((column) => column.name),
    };
  }

  /**
   * Resolve a caller-supplied sort column against the real column list, so the
   * identifier never reaches the SQL text unvalidated.
   */
  private resolveOrderBy(table: string, requested: string | undefined): string | null {
    if (!requested) return null;
    const columns = this.columns(table).map((column) => column.name);
    if (columns.includes(requested)) return requested;
    if (requested.toLowerCase() === 'rowid' && this.hasRowid(table)) return 'rowid';
    return null;
  }

  private searchClause(table: string, search: string | undefined): { sql: string; params: string[] } {
    const term = search?.trim();
    if (!term) return { sql: '', params: [] };
    const columns = this.columns(table).filter((column) => !BLOB_KINDS.has(column.type.toLowerCase()));
    if (columns.length === 0) return { sql: '', params: [] };
    const pattern = likePattern(term);
    const clauses = columns.map((column) => `CAST(${quoteIdent(column.name)} AS TEXT) LIKE ? ESCAPE '\\'`);
    return { sql: `(${clauses.join(' OR ')})`, params: columns.map(() => pattern) };
  }

  private requireFilterValue(column: DbColumn, op: DbFilterOp, value: string | undefined, label: string): string {
    if (value === undefined || value === '') {
      throw new DbViewerError('BAD_REQUEST', `Filter on "${column.name}" needs a ${label}`);
    }
    if (value.length > MAX_FILTER_VALUE_CHARS) {
      throw new DbViewerError('BAD_REQUEST', `Filter on "${column.name}" is too long`);
    }
    return value;
  }

  private normalizeTimestamp(column: DbColumn, value: string): string {
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) {
      throw new DbViewerError('BAD_REQUEST', `Filter on "${column.name}" needs a valid date/time`);
    }
    return new Date(parsed).toISOString();
  }

  private coerce(column: DbColumn, value: string): string | number {
    if (!isNumericColumn(column)) return value;
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
      throw new DbViewerError('BAD_REQUEST', `Filter on "${column.name}" needs a number`);
    }
    return numeric;
  }

  /** Translate one column filter into a SQL clause plus bound parameters. */
  private buildFilter(column: DbColumn, filter: DbColumnFilter): { sql: string; params: Array<string | number> } | null {
    if (typeof filter !== 'object' || filter === null) {
      throw new DbViewerError('BAD_REQUEST', 'Each filter must be an object');
    }
    if (typeof filter.column !== 'string' || filter.column.length === 0) {
      throw new DbViewerError('BAD_REQUEST', 'Each filter needs a column name');
    }
    const op = filter.op;
    if (!FILTER_OPS.has(op)) {
      throw new DbViewerError('BAD_REQUEST', `Unsupported filter operator: ${String(op)}`);
    }
    if (isBlobColumn(column) && op !== 'isNull' && op !== 'isNotNull') {
      throw new DbViewerError('BAD_REQUEST', `Column "${column.name}" holds binary data and cannot be filtered`);
    }

    const ident = quoteIdent(column.name);

    if (op === 'isNull') return { sql: `${ident} IS NULL`, params: [] };
    if (op === 'isNotNull') return { sql: `${ident} IS NOT NULL`, params: [] };

    if (TEXT_OPS.has(op)) {
      const raw = this.requireFilterValue(column, op, filter.value, 'value');
      const escaped = escapeLikeLiteral(raw);
      const pattern = op === 'contains' || op === 'notContains'
        ? `%${escaped}%`
        : op === 'startsWith'
          ? `${escaped}%`
          : op === 'endsWith'
            ? `%${escaped}`
            : escaped;
      const textual = `IFNULL(CAST(${ident} AS TEXT), '')`;
      if (op === 'equals' || op === 'notEquals') {
        // Exact matches compare against the raw value so column affinity applies.
        const operator = COMPARISON_SQL[op] ?? '=';
        return { sql: `${ident} ${operator} ?`, params: [this.coerce(column, raw)] };
      }
      const negate = op === 'notContains';
      return { sql: `${textual} ${negate ? 'NOT LIKE' : 'LIKE'} ? ESCAPE '\\'`, params: [pattern] };
    }

    if (RANGE_OPS.has(op)) {
      const raw = this.requireFilterValue(column, op, filter.value, 'value');
      const operator = COMPARISON_SQL[op] ?? '=';
      const bound = filter.isDate && !isNumericColumn(column)
        ? this.normalizeTimestamp(column, raw)
        : this.coerce(column, raw);
      return { sql: `${ident} ${operator} ?`, params: [bound] };
    }

    if (op === 'between') {
      const first = this.requireFilterValue(column, op, filter.value, 'start value');
      const second = this.requireFilterValue(column, op, filter.value2, 'end value');
      const dateMode = filter.isDate && !isNumericColumn(column);
      const low = dateMode ? this.normalizeTimestamp(column, first) : this.coerce(column, first);
      const high = dateMode ? this.normalizeTimestamp(column, second) : this.coerce(column, second);
      return { sql: `${ident} BETWEEN ? AND ?`, params: [low, high] };
    }

    throw new DbViewerError('BAD_REQUEST', `Unsupported filter operator: ${String(op)}`);
  }

  /**
   * Combine the global search with per-column filters. Unknown columns and bad
   * operators are rejected before any SQL text is assembled.
   */
  private buildWhere(
    table: string,
    search: string | undefined,
    filters: DbColumnFilter[] | undefined,
  ): { sql: string; params: Array<string | number> } {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    const globalSearch = this.searchClause(table, search);
    if (globalSearch.sql) {
      clauses.push(globalSearch.sql);
      params.push(...globalSearch.params);
    }

    if (filters && filters.length > 0) {
      if (!Array.isArray(filters)) {
        throw new DbViewerError('BAD_REQUEST', 'filters must be an array');
      }
      if (filters.length > MAX_FILTERS) {
        throw new DbViewerError('BAD_REQUEST', `Too many filters (max ${MAX_FILTERS})`);
      }
      const columns = new Map(this.columns(table).map((column) => [column.name, column]));
      for (const filter of filters) {
        const name = typeof filter?.column === 'string' ? filter.column : '';
        const column = columns.get(name);
        if (!column) throw new DbViewerError('BAD_REQUEST', `Unknown column: ${name}`);
        const built = this.buildFilter(column, filter);
        if (built) {
          clauses.push(built.sql);
          params.push(...built.params);
        }
      }
    }

    return { sql: clauses.join(' AND '), params };
  }

  rowsPage(table: string, query: DbRowsQuery = {}): DbRowsResponse {
    const started = performance.now();
    this.requireObject(table);
    const columns = this.columns(table);
    const limit = Math.min(1_000, Math.max(1, Math.trunc(query.limit ?? 100)));
    const offset = Math.max(0, Math.trunc(query.offset ?? 0));
    const orderDir: 'asc' | 'desc' = query.orderDir === 'asc' ? 'asc' : 'desc';
    const orderBy = this.resolveOrderBy(table, query.orderBy);
    const search = query.search?.trim() ? query.search.trim() : null;
    const filters = query.filters ?? [];
    const where = this.buildWhere(table, search ?? undefined, filters);

    const useRowid = this.hasRowid(table);
    const rowidSelect = useRowid ? 'rowid AS __rowid' : 'NULL AS __rowid';
    const orderParts: string[] = [];
    if (orderBy) orderParts.push(`${quoteIdent(orderBy)} ${orderDir.toUpperCase()}`);
    if (useRowid) orderParts.push('rowid DESC');
    const orderClause = orderParts.length > 0 ? ` ORDER BY ${orderParts.join(', ')}` : '';

    const whereClause = where.sql ? ` WHERE ${where.sql}` : '';
    const totalRow = this.row(
      `SELECT COUNT(*) AS c FROM ${quoteIdent(table)}${whereClause}`,
      ...where.params,
    );
    const total = toInteger(totalRow?.c, 0);

    const records = this.rows(
      `SELECT ${rowidSelect}, * FROM ${quoteIdent(table)}${whereClause}${orderClause} LIMIT ? OFFSET ?`,
      ...where.params,
      limit,
      offset,
    );

    const rowIds: Array<number | null> = [];
    const rows: DbCell[][] = [];
    for (const record of records) {
      const rawRowid = record.__rowid;
      rowIds.push(typeof rawRowid === 'number' ? rawRowid : typeof rawRowid === 'bigint' ? Number(rawRowid) : null);
      const cellSource: Record<string, SQLOutputValue> = {};
      for (const key of Object.keys(record)) {
        if (key === '__rowid') continue;
        cellSource[key] = record[key] as SQLOutputValue;
      }
      rows.push(toCells(cellSource, GRID_CELL_CHARS));
    }

    return {
      table,
      columns,
      rows,
      rowIds,
      total,
      limit,
      offset,
      orderBy,
      orderDir,
      search,
      filters,
      durationMs: Math.round(performance.now() - started),
    };
  }

  rowById(table: string, rowId: number): DbRowResponse {
    this.requireObject(table);
    if (!this.hasRowid(table)) {
      throw new DbViewerError('BAD_REQUEST', `Table ${table} has no rowid`);
    }
    const columns = this.columns(table);
    const record = this.row(`SELECT * FROM ${quoteIdent(table)} WHERE rowid = ?`, rowId);
    if (!record) {
      return { table, columns, row: null, rowId };
    }
    return { table, columns, row: toCells(record, DETAIL_CELL_CHARS), rowId };
  }

  /** Every matching row as raw cells, for CSV export. */
  exportRows(table: string, query: DbRowsQuery = {}): { columns: DbColumn[]; rows: DbCell[][] } {
    this.requireObject(table);
    const columns = this.columns(table);
    const orderBy = this.resolveOrderBy(table, query.orderBy);
    const search = query.search?.trim() ? query.search.trim() : null;
    const where = this.buildWhere(table, search ?? undefined, query.filters ?? []);
    const whereClause = where.sql ? ` WHERE ${where.sql}` : '';
    const orderClause = orderBy ? ` ORDER BY ${quoteIdent(orderBy)} ${query.orderDir === 'asc' ? 'ASC' : 'DESC'}` : '';
    const records = this.rows(
      `SELECT * FROM ${quoteIdent(table)}${whereClause}${orderClause} LIMIT ?`,
      ...where.params,
      MAX_EXPORT_ROWS,
    );
    return { columns, rows: records.map((record) => toCells(record, DETAIL_CELL_CHARS)) };
  }

  /**
   * Execute one read-only statement.
   *
   * The statement is validated twice: a single-statement check on a
   * literal-stripped copy, then `PRAGMA query_only` while it compiles and runs.
   */
  query(sql: string, limit = 500): DbQueryResponse {
    const started = performance.now();
    const trimmed = sql.trim();
    if (trimmed.length === 0) throw new DbViewerError('BAD_REQUEST', 'SQL is empty');
    if (trimmed.length > 20_000) throw new DbViewerError('BAD_REQUEST', 'SQL is too long (20,000 char limit)');

    const stripped = stripSqlNoise(trimmed);
    const statements = stripped.split(';').map((part) => part.trim()).filter((part) => part.length > 0);
    if (statements.length === 0) throw new DbViewerError('BAD_REQUEST', 'No executable statement found');
    if (statements.length > 1) {
      throw new DbViewerError('BAD_REQUEST', 'Only one statement may run at a time');
    }
    const head = statements[0] ?? '';
    const keyword = /^([a-zA-Z]+)/.exec(head)?.[1]?.toLowerCase() ?? '';
    if (!READ_ONLY_KEYWORDS.has(keyword)) {
      throw new DbViewerError(
        'BAD_REQUEST',
        `Read-only console: statements must start with ${[...READ_ONLY_KEYWORDS].join(', ').toUpperCase()}`,
      );
    }

    const rowLimit = Math.min(MAX_QUERY_ROWS, Math.max(1, Math.trunc(limit)));
    let records: Record<string, SQLOutputValue>[] = [];
    let queryOnlyEnabled = false;
    try {
      this.db.exec('PRAGMA query_only = ON');
      queryOnlyEnabled = true;
      const statement = this.db.prepare(trimmed);
      records = statement.all() as Record<string, SQLOutputValue>[];
    } catch (error) {
      throw new DbViewerError(
        'QUERY_FAILED',
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      if (queryOnlyEnabled) {
        try {
          this.db.exec('PRAGMA query_only = OFF');
        } catch {
          // The connection may already be closing; nothing else to restore.
        }
      }
    }

    const truncated = records.length > rowLimit;
    const visible = truncated ? records.slice(0, rowLimit) : records;
    const firstRecord = visible[0];
    const columnNames = firstRecord ? Object.keys(firstRecord) : [];

    return {
      sql: trimmed,
      columns: columnNames,
      rows: visible.map((record) => toCells(record, GRID_CELL_CHARS)),
      rowCount: visible.length,
      truncated,
      limit: rowLimit,
      durationMs: Math.round(performance.now() - started),
    };
  }
}
