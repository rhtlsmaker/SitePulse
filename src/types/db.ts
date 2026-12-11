/**
 * Read-only SQLite DB viewer types.
 *
 * Every value crossing the API boundary is JSON-safe: BLOBs are summarized,
 * oversized TEXT is truncated with its original length preserved in `n`.
 */

export type DbCellKind = 'null' | 'int' | 'real' | 'text' | 'blob';

export interface DbCell {
  /** Display value. `null` only when the column value is SQL NULL. */
  v: string | number | null;
  /** Storage class actually observed for the value. */
  t: DbCellKind;
  /** Original char count (text) or byte count (blob) when truncated/summarized. */
  n?: number;
  /** True when `v` holds only a prefix of the stored text. */
  truncated?: boolean;
}

export interface DbColumn {
  name: string;
  type: string;
  notNull: boolean;
  primaryKey: boolean;
  defaultValue: string | null;
}

export interface DbTableInfo {
  name: string;
  type: 'table' | 'view';
  rowCount: number;
  /** False when the count could not be computed (e.g. a throwing view). */
  rowCountExact: boolean;
  /** Bytes held by the table and its indexes (null when dbstat is unavailable). */
  bytes: number | null;
  indexBytes: number | null;
  columnCount: number;
}

export interface DbInfo {
  path: string;
  /** True when the database file exists on disk (false for `:memory:`). */
  onDisk: boolean;
  fileSizeBytes: number;
  pageSize: number;
  pageCount: number;
  freelistCount: number;
  sqliteVersion: string;
  journalMode: string;
  encoding: string;
  tables: DbTableInfo[];
  totalRows: number;
  /** Companion `-wal` / `-shm` / `-journal` file sizes when present. */
  sidecars: Array<{ name: string; bytes: number }>;
  readOnly: true;
  generatedAt: string;
}

export interface DbRowsQuery {
  limit?: number;
  offset?: number;
  orderBy?: string;
  orderDir?: 'asc' | 'desc';
  /** Case-insensitive substring match across every column. */
  search?: string;
  /** Per-column filters, ANDed together with the global search. */
  filters?: DbColumnFilter[];
}

export type DbFilterOp =
  | 'contains'
  | 'notContains'
  | 'equals'
  | 'notEquals'
  | 'startsWith'
  | 'endsWith'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between'
  | 'isNull'
  | 'isNotNull';

/**
 * One column filter. `value`/`value2` travel as strings and are coerced against
 * the column's declared type on the server; `isDate` asks for ISO-8601
 * timestamp normalization before comparison.
 */
export interface DbColumnFilter {
  column: string;
  op: DbFilterOp;
  value?: string;
  value2?: string;
  /** Compare as timestamps (lexicographic on normalized ISO-8601 values). */
  isDate?: boolean;
}

export interface DbRowsResponse {
  table: string;
  columns: DbColumn[];
  rows: DbCell[][];
  /** Row identifiers usable with the single-row endpoint (null when unavailable). */
  rowIds: Array<number | null>;
  total: number;
  limit: number;
  offset: number;
  orderBy: string | null;
  orderDir: 'asc' | 'desc';
  search: string | null;
  filters: DbColumnFilter[];
  durationMs: number;
}

export interface DbIndexInfo {
  name: string;
  unique: boolean;
  origin: string;
  partial: boolean;
  columns: string[];
  sql: string | null;
}

export interface DbForeignKeyInfo {
  from: string;
  table: string;
  to: string | null;
  onUpdate: string;
  onDelete: string;
}

export interface DbSchemaResponse {
  table: string;
  type: 'table' | 'view';
  sql: string | null;
  columns: DbColumn[];
  indexes: DbIndexInfo[];
  foreignKeys: DbForeignKeyInfo[];
  rowCount: number;
  /** Column list that `SELECT *` would return, in order. */
  columnNames: string[];
}

export interface DbQueryRequest {
  sql: string;
  limit?: number;
}

export interface DbQueryResponse {
  sql: string;
  columns: string[];
  rows: DbCell[][];
  rowCount: number;
  truncated: boolean;
  limit: number;
  durationMs: number;
}

export interface DbRowResponse {
  table: string;
  columns: DbColumn[];
  row: DbCell[] | null;
  rowId: number;
}
