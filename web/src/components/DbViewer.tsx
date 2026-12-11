import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import type {
  DbCell,
  DbColumn,
  DbColumnFilter,
  DbFilterOp,
  DbInfo,
  DbQueryResponse,
  DbRowsResponse,
  DbSchemaResponse,
  DbTableInfo,
} from '../../../src/types/db.js';
import {
  fetchDbInfo,
  fetchDbRow,
  fetchDbRows,
  fetchDbSchema,
  getDbExportUrl,
  runDbQuery,
} from '../api/client.js';
import '../db-viewer.css';

type DbTab = 'data' | 'schema' | 'sql';
type ColumnKind = 'date' | 'number' | 'boolean' | 'text' | 'blob';

const PAGE_SIZES = [50, 100, 250, 500, 1000];
const DEFAULT_TABLE = 'monitor_checks';
const AUTO_REFRESH_MS = 8000;

const BOOLEAN_COLUMNS = new Set(['healthy', 'paused', 'frame_blocked', 'keyword_matched', 'allow_private_hosts']);
const DATE_NAME_RE = /(_at|_date|_time|^date_|^time_|timestamp)/i;
const DATE_TYPE_RE = /DATE|TIME/i;
const NUM_TYPE_RE = /INT|REAL|NUM|DOUBLE|FLOAT|DEC/i;

const TEXT_OPERATORS: Array<{ op: DbFilterOp; label: string }> = [
  { op: 'contains', label: '포함' },
  { op: 'notContains', label: '미포함' },
  { op: 'equals', label: '같음' },
  { op: 'notEquals', label: '다름' },
  { op: 'startsWith', label: '시작 문자' },
  { op: 'endsWith', label: '끝 문자' },
  { op: 'isNull', label: 'NULL 값만' },
  { op: 'isNotNull', label: 'NULL 제외' },
];

const NUMBER_OPERATORS: Array<{ op: DbFilterOp; label: string }> = [
  { op: 'equals', label: '같음 (=)' },
  { op: 'notEquals', label: '다름 (≠)' },
  { op: 'gt', label: '초과 (>)' },
  { op: 'gte', label: '이상 (≥)' },
  { op: 'lt', label: '미만 (<)' },
  { op: 'lte', label: '이하 (≤)' },
  { op: 'between', label: '사이 (범위)' },
  { op: 'isNull', label: 'NULL 값만' },
  { op: 'isNotNull', label: 'NULL 제외' },
];

const BOOLEAN_OPERATORS: Array<{ op: DbFilterOp; label: string }> = [
  { op: 'equals', label: '값이' },
  { op: 'isNull', label: 'NULL 값만' },
  { op: 'isNotNull', label: 'NULL 제외' },
];

const DATE_PRESETS: Array<{ key: '1h' | 'today' | '24h' | '7d' | '30d'; label: string }> = [
  { key: '1h', label: '최근 1시간' },
  { key: 'today', label: '오늘' },
  { key: '24h', label: '최근 24시간' },
  { key: '7d', label: '최근 7일' },
  { key: '30d', label: '최근 30일' },
];

const OP_SYMBOL: Record<DbFilterOp, string> = {
  contains: '⊃',
  notContains: '⊅',
  equals: '=',
  notEquals: '≠',
  startsWith: '↦',
  endsWith: '↤',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  between: '↔',
  isNull: 'is NULL',
  isNotNull: 'not NULL',
};

const SQL_EXAMPLES: Array<{ label: string; sql: string }> = [
  {
    label: '최근 점검 로그',
    sql: 'SELECT checked_at, status_code, healthy, duration_ms, final_url\nFROM monitor_checks\nORDER BY checked_at DESC\nLIMIT 50;',
  },
  {
    label: '사이트별 요약',
    sql: [
      'SELECT t.name AS site,',
      '       COUNT(*) AS checks,',
      '       SUM(CASE WHEN c.healthy = 0 THEN 1 ELSE 0 END) AS down_count,',
      '       ROUND(AVG(c.duration_ms)) AS avg_ms,',
      '       MAX(c.checked_at) AS last_checked_at',
      'FROM monitor_checks c',
      'JOIN monitor_targets t ON t.id = c.target_id',
      'GROUP BY t.name',
      'ORDER BY checks DESC;',
    ].join('\n'),
  },
  {
    label: '상태코드 분포',
    sql: 'SELECT status_code, healthy, COUNT(*) AS n\nFROM monitor_checks\nGROUP BY status_code, healthy\nORDER BY n DESC;',
  },
  {
    label: '장애(DOWN) 이력',
    sql: 'SELECT checked_at, t.name AS site, status_code, error, error_code\nFROM monitor_checks c\nJOIN monitor_targets t ON t.id = c.target_id\nWHERE c.healthy = 0\nORDER BY checked_at DESC\nLIMIT 100;',
  },
  {
    label: '시간대별 응답시간',
    sql: 'SELECT substr(checked_at, 12, 5) AS hhmm, ROUND(AVG(duration_ms)) AS avg_ms, COUNT(*) AS n\nFROM monitor_checks\nGROUP BY hhmm\nORDER BY hhmm;',
  },
  { label: '테이블 구조', sql: 'PRAGMA table_info(monitor_checks);' },
];

/* ------------------------------------------------------------------ *
 * helpers
 * ------------------------------------------------------------------ */

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = value >= 100 || unit === 0 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

function formatCount(value: number): string {
  return value.toLocaleString('ko-KR');
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function briefTableName(info: DbInfo | null, name: string): string {
  const table = info?.tables.find((entry) => entry.name === name);
  if (!table) return name;
  return table.type === 'view' ? `${name} (view)` : name;
}

function typeLabel(column: DbColumn): string {
  const trimmed = column.type.trim();
  return trimmed.length === 0 ? 'ANY' : trimmed.toUpperCase();
}

function columnKind(column: DbColumn): ColumnKind {
  const type = column.type.trim().toUpperCase();
  if (type === 'BLOB') return 'blob';
  if (BOOLEAN_COLUMNS.has(column.name.toLowerCase())) return 'boolean';
  if (DATE_NAME_RE.test(column.name) || DATE_TYPE_RE.test(type)) return 'date';
  if (NUM_TYPE_RE.test(type)) return 'number';
  return 'text';
}

/** ISO-8601 (UTC) → value usable by `<input type="datetime-local">`. */
function isoToLocalInput(iso: string | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/** `<input type="datetime-local">` (browser local time) → ISO-8601 UTC. */
function localInputToIso(value: string): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

function formatStamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function presetRange(key: '1h' | 'today' | '24h' | '7d' | '30d'): { from: string; to: string } {
  const now = new Date();
  const from = new Date(now.getTime());
  if (key === 'today') from.setHours(0, 0, 0, 0);
  if (key === '1h') from.setTime(now.getTime() - 3_600_000);
  if (key === '24h') from.setTime(now.getTime() - 86_400_000);
  if (key === '7d') from.setTime(now.getTime() - 7 * 86_400_000);
  if (key === '30d') from.setTime(now.getTime() - 30 * 86_400_000);
  return { from: from.toISOString(), to: now.toISOString() };
}

function describeFilter(filter: DbColumnFilter): string {
  if (filter.op === 'isNull') return `${filter.column} is NULL`;
  if (filter.op === 'isNotNull') return `${filter.column} not NULL`;
  const format = (value: string | undefined): string => {
    if (!value) return '';
    if (filter.isDate) {
      const iso = localInputToIso(value) ?? value;
      return formatStamp(iso);
    }
    return value;
  };
  const left = format(filter.value);
  if (filter.op === 'between') return `${filter.column} ${left} ~ ${format(filter.value2)}`;
  return `${filter.column} ${OP_SYMBOL[filter.op]} ${left}`.trim();
}

function rowKey(rowIds: Array<number | null>, index: number): string {
  const id = rowIds[index];
  return id === null || id === undefined ? `i-${index}` : `r-${id}`;
}

/* ------------------------------------------------------------------ *
 * cells & grid
 * ------------------------------------------------------------------ */

function DataCell({ cell }: { cell: DbCell | undefined }) {
  if (!cell || cell.v === null) return <span className="dbv-cell-null">NULL</span>;
  if (cell.t === 'blob') {
    return (
      <span className="dbv-cell-blob" title="BLOB 값은 실제 바이트 대신 크기만 표시됩니다">
        {cell.v}
      </span>
    );
  }
  const text = String(cell.v);
  return (
    <span className={`dbv-cell dbv-cell-${cell.t}${cell.truncated ? ' is-truncated' : ''}`} title={text}>
      {text}
      {cell.truncated ? <em className="dbv-cell-more">…</em> : null}
    </span>
  );
}

function FunnelIcon() {
  return (
    <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true" focusable="false">
      <path
        d="M3 5h18l-7 8.5V20l-4-2.2v-4.3L3 5Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function DataGrid({
  columns,
  rows,
  visible,
  rowIds,
  orderBy,
  orderDir,
  onSort,
  sortable,
  onRowClick,
  selectedRowId,
  filterableColumns,
  activeFilterColumns,
  onOpenFilter,
}: {
  columns: string[];
  rows: DbCell[][];
  visible?: number[];
  rowIds?: Array<number | null>;
  orderBy?: string | null;
  orderDir?: 'asc' | 'desc';
  onSort?: (column: string) => void;
  sortable?: boolean;
  onRowClick?: (index: number) => void;
  selectedRowId?: number | null;
  filterableColumns?: Set<string>;
  activeFilterColumns?: Set<string>;
  onOpenFilter?: (column: string, rect: DOMRect, element: HTMLElement) => void;
}) {
  const indexes = visible ?? columns.map((_, index) => index);
  if (columns.length === 0) return <p className="dbv-empty">표시할 컬럼이 없습니다.</p>;
  if (indexes.length === 0) {
    return <p className="dbv-empty">모든 컬럼이 숨겨져 있습니다. 상단의 `컬럼`에서 다시 표시하세요.</p>;
  }

  return (
    <div className="dbv-grid-wrap">
      <table className="dbv-grid">
        <thead>
          <tr>
            <th className="dbv-gutter" aria-label="행 번호">
              #
            </th>
            {indexes.map((index) => {
              const name = columns[index] ?? '';
              const active = Boolean(sortable && orderBy === name);
              const filterActive = Boolean(activeFilterColumns?.has(name));
              const canFilter = Boolean(onOpenFilter && filterableColumns?.has(name));
              return (
                <th key={`${name}-${index}`} className={active ? 'is-sorted' : ''}>
                  <div className="dbv-th">
                    {sortable ? (
                      <button
                        type="button"
                        className="dbv-sort-btn"
                        onClick={() => onSort?.(name)}
                        title={`${name} 기준 정렬`}
                      >
                        <span className="dbv-col-name">{name}</span>
                        <span className={`dbv-sort-arrow ${active ? 'is-active' : ''}`}>
                          {active ? (orderDir === 'asc' ? '▲' : '▼') : '⇅'}
                        </span>
                      </button>
                    ) : (
                      <span className="dbv-th-static">
                        <span className="dbv-col-name">{name}</span>
                      </span>
                    )}
                    {canFilter && (
                      <button
                        type="button"
                        className={`dbv-filter-btn${filterActive ? ' is-active' : ''}`}
                        title={`${name} 열 필터`}
                        aria-label={`${name} 열 필터`}
                        onClick={(event) =>
                          onOpenFilter?.(name, event.currentTarget.getBoundingClientRect(), event.currentTarget)
                        }
                      >
                        <FunnelIcon />
                      </button>
                    )}
                  </div>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => {
            const id = rowIds?.[rowIndex] ?? null;
            const selected = selectedRowId !== undefined && selectedRowId !== null && id === selectedRowId;
            return (
              <tr
                key={rowKey(rowIds ?? [], rowIndex)}
                className={`${onRowClick ? 'is-clickable' : ''}${selected ? ' is-selected' : ''}`}
                onClick={onRowClick ? () => onRowClick(rowIndex) : undefined}
              >
                <td className="dbv-gutter mono">{rowIndex + 1}</td>
                {indexes.map((index) => (
                  <td key={`c-${index}`}>
                    <DataCell cell={row[index]} />
                  </td>
                ))}
              </tr>
            );
          })}
          {rows.length === 0 && (
            <tr>
              <td className="dbv-empty-cell" colSpan={indexes.length + 1}>
                조건에 맞는 행이 없습니다.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * floating popover
 * ------------------------------------------------------------------ */

function FloatingPanel({
  anchorRect,
  anchorElement,
  width,
  onClose,
  children,
}: {
  anchorRect: DOMRect;
  anchorElement: HTMLElement | null;
  width: number;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ visibility: 'hidden' });

  useEffect(() => {
    const panelWidth = Math.min(width, window.innerWidth - 16);
    const left = Math.min(Math.max(8, anchorRect.left), Math.max(8, window.innerWidth - panelWidth - 8));
    const top = Math.min(anchorRect.bottom + 6, Math.max(8, window.innerHeight - 120));
    setStyle({
      position: 'fixed',
      left,
      top,
      width: panelWidth,
      maxHeight: Math.max(180, window.innerHeight - top - 16),
    });
  }, [anchorRect, width]);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node | null;
      if (ref.current && target && ref.current.contains(target)) return;
      if (anchorElement && target && anchorElement.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    const onScroll = (): void => onClose();
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onClose);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [anchorElement, onClose]);

  return (
    <div ref={ref} className="dbv-popover" style={style} role="dialog">
      {children}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * column filter editor
 * ------------------------------------------------------------------ */

function ColumnFilterEditor({
  column,
  current,
  onApply,
  onClear,
}: {
  column: DbColumn;
  current: DbColumnFilter | undefined;
  onApply: (filter: DbColumnFilter | null) => void;
  onClear: () => void;
}) {
  const kind = columnKind(column);
  const initialOp: DbFilterOp = current?.op
    ?? (kind === 'date' ? 'between' : kind === 'number' ? 'equals' : kind === 'boolean' ? 'equals' : 'contains');

  const [op, setOp] = useState<DbFilterOp>(initialOp);
  const [value, setValue] = useState(current && !current.isDate ? current.value ?? '' : '');
  const [value2, setValue2] = useState(current && !current.isDate ? current.value2 ?? '' : '');
  const [dateFrom, setDateFrom] = useState(current?.isDate ? isoToLocalInput(current.value) : '');
  const [dateTo, setDateTo] = useState(current?.isDate ? isoToLocalInput(current.value2) : '');

  const operators = kind === 'number' ? NUMBER_OPERATORS : kind === 'boolean' ? BOOLEAN_OPERATORS : TEXT_OPERATORS;

  const apply = (): void => {
    if (kind === 'date') {
      const fromIso = localInputToIso(dateFrom);
      const toIso = localInputToIso(dateTo);
      if (fromIso && toIso) {
        onApply({ column: column.name, op: 'between', value: fromIso, value2: toIso, isDate: true });
      } else if (fromIso) {
        onApply({ column: column.name, op: 'gte', value: fromIso, isDate: true });
      } else if (toIso) {
        onApply({ column: column.name, op: 'lte', value: toIso, isDate: true });
      } else {
        onClear();
      }
      return;
    }
    if (op === 'isNull' || op === 'isNotNull') {
      onApply({ column: column.name, op });
      return;
    }
    if (op === 'between') {
      onApply({ column: column.name, op, value, value2 });
      return;
    }
    onApply({ column: column.name, op, value });
  };

  const needsValue = op !== 'isNull' && op !== 'isNotNull';
  const canApply = kind === 'date'
    ? true
    : !needsValue || (value.trim().length > 0 && (op !== 'between' || value2.trim().length > 0));
  const hasExisting = Boolean(current);

  return (
    <div className="dbv-pop">
      <div className="dbv-pop-head">
        <span className="dbv-pop-title mono">{column.name}</span>
        <span className="dbv-pop-type mono">{typeLabel(column)}</span>
      </div>

      {kind === 'date' ? (
        <div className="dbv-pop-body">
          <div className="dbv-preset-row">
            {DATE_PRESETS.map((preset) => (
              <button
                key={preset.key}
                type="button"
                className="dbv-chip"
                onClick={() => {
                  const range = presetRange(preset.key);
                  setDateFrom(isoToLocalInput(range.from));
                  setDateTo(isoToLocalInput(range.to));
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <label className="dbv-field">
            <span>시작 (이상)</span>
            <input
              type="datetime-local"
              step="1"
              value={dateFrom}
              onChange={(event) => setDateFrom(event.target.value)}
            />
          </label>
          <label className="dbv-field">
            <span>종료 (이하)</span>
            <input
              type="datetime-local"
              step="1"
              value={dateTo}
              onChange={(event) => setDateTo(event.target.value)}
            />
          </label>
          <p className="dbv-pop-hint">
            초 단위까지 지정할 수 있습니다. 한쪽만 입력하면 이상/이하 조건으로 적용되고, 모두 비우면 해제됩니다.
          </p>
        </div>
      ) : (
        <div className="dbv-pop-body">
          <label className="dbv-field">
            <span>조건</span>
            <select value={op} onChange={(event) => setOp(event.target.value as DbFilterOp)}>
              {operators.map((entry) => (
                <option key={entry.op} value={entry.op}>
                  {entry.label}
                </option>
              ))}
            </select>
          </label>

          {needsValue && kind === 'boolean' && (
            <label className="dbv-field">
              <span>값</span>
              <select value={value || '1'} onChange={(event) => setValue(event.target.value)}>
                <option value="1">예 (1)</option>
                <option value="0">아니오 (0)</option>
              </select>
            </label>
          )}

          {needsValue && kind !== 'boolean' && (
            <label className="dbv-field">
              <span>{op === 'between' ? '시작 값' : '값'}</span>
              <input
                type={kind === 'number' ? 'number' : 'text'}
                value={value}
                onChange={(event) => setValue(event.target.value)}
                placeholder={kind === 'number' ? '숫자' : '문자열'}
                autoFocus
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && canApply) apply();
                }}
              />
            </label>
          )}

          {op === 'between' && kind === 'number' && (
            <label className="dbv-field">
              <span>끝 값</span>
              <input
                type="number"
                value={value2}
                onChange={(event) => setValue2(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && canApply) apply();
                }}
              />
            </label>
          )}
        </div>
      )}

      <div className="dbv-pop-actions">
        <button type="button" className="dbv-btn" onClick={onClear} disabled={!hasExisting}>
          해제
        </button>
        <button type="button" className="dbv-btn is-primary" onClick={apply} disabled={!canApply}>
          적용
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * column visibility manager
 * ------------------------------------------------------------------ */

function ColumnManager({
  columns,
  hidden,
  onToggle,
  onShowAll,
  onHideAll,
  onReset,
}: {
  columns: DbColumn[];
  hidden: Set<string>;
  onToggle: (name: string, show: boolean) => void;
  onShowAll: () => void;
  onHideAll: () => void;
  onReset: () => void;
}) {
  return (
    <div className="dbv-pop">
      <div className="dbv-pop-head">
        <span className="dbv-pop-title">컬럼 표시</span>
        <span className="dbv-pop-type mono">
          {columns.length - hidden.size}/{columns.length}
        </span>
      </div>
      <div className="dbv-pop-body dbv-col-list">
        {columns.map((column) => (
          <label key={column.name} className="dbv-col-item">
            <input
              type="checkbox"
              checked={!hidden.has(column.name)}
              onChange={(event) => onToggle(column.name, event.target.checked)}
            />
            <span className="dbv-col-item-name mono">{column.name}</span>
            <span className="dbv-col-item-type mono">{typeLabel(column)}</span>
          </label>
        ))}
      </div>
      <div className="dbv-pop-actions">
        <button type="button" className="dbv-btn" onClick={onShowAll}>
          전체 표시
        </button>
        <button type="button" className="dbv-btn" onClick={onHideAll}>
          모두 숨김
        </button>
        <button type="button" className="dbv-btn" onClick={onReset}>
          기본값
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * row detail drawer
 * ------------------------------------------------------------------ */

function RowDetailDrawer({
  table,
  rowId,
  columns,
  row,
  loading,
  error,
  onClose,
}: {
  table: string;
  rowId: number | null;
  columns: DbColumn[];
  row: DbCell[] | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState<string | null>(null);

  const copy = (label: string, value: string): void => {
    void navigator.clipboard?.writeText(value).then(
      () => {
        setCopied(label);
        window.setTimeout(() => setCopied(null), 1200);
      },
      () => setCopied(null),
    );
  };

  const json = useMemo(() => {
    if (!row) return '';
    const record: Record<string, unknown> = {};
    columns.forEach((column, index) => {
      record[column.name] = row[index]?.v ?? null;
    });
    return JSON.stringify(record, null, 2);
  }, [columns, row]);

  return (
    <div className="dbv-drawer" role="dialog" aria-label="행 상세">
      <div className="dbv-drawer-head">
        <div>
          <h3>행 상세</h3>
          <p className="mono">
            {table} · rowid {rowId ?? '—'}
          </p>
        </div>
        <div className="dbv-drawer-actions">
          <button type="button" className="dbv-btn" onClick={() => copy('json', json)} disabled={!row}>
            {copied === 'json' ? '복사됨 ✓' : 'JSON 복사'}
          </button>
          <button type="button" className="dbv-icon-btn" onClick={onClose} aria-label="닫기">
            ✕
          </button>
        </div>
      </div>
      <div className="dbv-drawer-body">
        {loading && <p className="dbv-empty">불러오는 중…</p>}
        {error && <p className="dbv-error-inline">{error}</p>}
        {!loading && !error && row && (
          <dl className="dbv-kv">
            {columns.map((column, index) => {
              const cell = row[index];
              const isLong = cell && typeof cell.v === 'string' && cell.v.length > 80;
              return (
                <div key={column.name} className={isLong ? 'is-long' : ''}>
                  <dt>
                    <span className="dbv-kv-name">{column.name}</span>
                    <span className="dbv-kv-type mono">{typeLabel(column)}</span>
                    {cell?.n !== undefined && cell.t !== 'null' ? (
                      <span className="dbv-kv-n">
                        {cell.t === 'blob' ? `${formatCount(cell.n)} B` : `${formatCount(cell.n)}자`}
                      </span>
                    ) : null}
                  </dt>
                  <dd>
                    {cell?.t === 'null' || !cell ? (
                      <span className="dbv-cell-null">NULL</span>
                    ) : (
                      <>
                        <pre className={cell.t === 'text' ? 'is-text' : ''}>{String(cell.v)}</pre>
                        {typeof cell.v === 'string' && cell.v.length > 40 ? (
                          <button
                            type="button"
                            className="dbv-mini-btn"
                            onClick={() => copy(column.name, String(cell.v))}
                          >
                            {copied === column.name ? '복사됨 ✓' : '값 복사'}
                          </button>
                        ) : null}
                      </>
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
        )}
        {!loading && !error && !row && <p className="dbv-empty">행을 선택하세요.</p>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * main view
 * ------------------------------------------------------------------ */

export function DbViewerView() {
  const [info, setInfo] = useState<DbInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [infoLoading, setInfoLoading] = useState(true);
  const [table, setTable] = useState('');
  const [tab, setTab] = useState<DbTab>('data');

  const [rowsData, setRowsData] = useState<DbRowsResponse | null>(null);
  const [rowsError, setRowsError] = useState<string | null>(null);
  const [rowsLoading, setRowsLoading] = useState(false);

  const [schema, setSchema] = useState<DbSchemaResponse | null>(null);
  const [schemaError, setSchemaError] = useState<string | null>(null);

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [orderBy, setOrderBy] = useState<string | null>(null);
  const [orderDir, setOrderDir] = useState<'asc' | 'desc'>('desc');
  const [limit, setLimit] = useState(100);
  const [offset, setOffset] = useState(0);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  const [filters, setFilters] = useState<DbColumnFilter[]>([]);
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(new Set());
  const [filterPop, setFilterPop] = useState<{ column: string; rect: DOMRect; element: HTMLElement } | null>(null);
  const [colPop, setColPop] = useState<{ rect: DOMRect; element: HTMLElement } | null>(null);

  const [detailOpen, setDetailOpen] = useState(false);
  const [detailRowId, setDetailRowId] = useState<number | null>(null);
  const [detailColumns, setDetailColumns] = useState<DbColumn[]>([]);
  const [detailRow, setDetailRow] = useState<DbCell[] | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [sql, setSql] = useState(SQL_EXAMPLES[0]?.sql ?? '');
  const [queryResult, setQueryResult] = useState<DbQueryResponse | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [queryRunning, setQueryRunning] = useState(false);

  const searchTimer = useRef<number | null>(null);

  const loadInfo = useCallback(async (): Promise<void> => {
    setInfoLoading(true);
    try {
      const next = await fetchDbInfo();
      setInfo(next);
      setInfoError(null);
      setTable((current) => {
        if (current && next.tables.some((entry) => entry.name === current)) return current;
        const preferred = next.tables.find((entry) => entry.name === DEFAULT_TABLE);
        return preferred?.name ?? next.tables[0]?.name ?? '';
      });
    } catch (error) {
      setInfoError(error instanceof Error ? error.message : String(error));
    } finally {
      setInfoLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  const onSearchChange = (value: string): void => {
    setSearchInput(value);
    if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    searchTimer.current = window.setTimeout(() => {
      setSearch(value);
      setOffset(0);
    }, 280);
  };

  useEffect(() => () => {
    if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
  }, []);

  const selectTable = (name: string): void => {
    if (name === table) return;
    setTable(name);
    setOrderBy(null);
    setOrderDir('desc');
    setOffset(0);
    setSearch('');
    setSearchInput('');
    setFilters([]);
    setFilterPop(null);
    setColPop(null);
    setRowsData(null);
    setSchema(null);
    setDetailOpen(false);
    setDetailRowId(null);
    setDetailRow(null);
  };

  const filtersKey = useMemo(() => JSON.stringify(filters), [filters]);

  useEffect(() => {
    if (!table) return;
    let cancelled = false;
    setRowsLoading(true);
    void fetchDbRows(table, {
      limit,
      offset,
      orderDir,
      ...(orderBy ? { orderBy } : {}),
      ...(search ? { search } : {}),
      ...(filters.length > 0 ? { filters } : {}),
    })
      .then((response) => {
        if (cancelled) return;
        setRowsData(response);
        setRowsError(null);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setRowsError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (!cancelled) setRowsLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // `filtersKey` tracks filter edits without re-fetching on array identity changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [table, limit, offset, orderBy, orderDir, search, filtersKey, reloadTick]);

  useEffect(() => {
    if (!table) return;
    let cancelled = false;
    void fetchDbSchema(table)
      .then((response) => {
        if (cancelled) return;
        setSchema(response);
        setSchemaError(null);
        setDetailColumns(response.columns);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setSchemaError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      cancelled = true;
    };
  }, [table, reloadTick]);

  // Column visibility is remembered per table.
  useEffect(() => {
    if (!table) return;
    try {
      const raw = window.localStorage.getItem(`sitepulse:dbviewer:hidden:${table}`);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      const names = Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
      setHiddenColumns(new Set(names));
    } catch {
      setHiddenColumns(new Set());
    }
  }, [table]);

  useEffect(() => {
    if (!autoRefresh || tab !== 'data') return undefined;
    const timer = window.setInterval(() => setReloadTick((tick) => tick + 1), AUTO_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [autoRefresh, tab]);

  useEffect(() => {
    if (!detailOpen) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setDetailOpen(false);
        setDetailRowId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [detailOpen]);

  const persistHidden = (next: Set<string>): void => {
    if (!table) return;
    try {
      window.localStorage.setItem(`sitepulse:dbviewer:hidden:${table}`, JSON.stringify([...next]));
    } catch {
      // Private-mode storage failures must not break the viewer.
    }
  };

  const columns = useMemo<DbColumn[]>(
    () => rowsData?.columns ?? schema?.columns ?? [],
    [rowsData, schema],
  );

  const visibleIndexes = useMemo(
    () => columns.map((column, index) => ({ column, index }))
      .filter((entry) => !hiddenColumns.has(entry.column.name))
      .map((entry) => entry.index),
    [columns, hiddenColumns],
  );

  const filterableColumns = useMemo(
    () => new Set(columns.filter((column) => columnKind(column) !== 'blob').map((column) => column.name)),
    [columns],
  );

  const activeFilterColumns = useMemo(
    () => new Set(filters.map((filter) => filter.column)),
    [filters],
  );

  const onSort = (column: string): void => {
    if (orderBy === column) {
      setOrderDir((current) => (current === 'asc' ? 'desc' : 'asc'));
    } else {
      setOrderBy(column);
      setOrderDir('desc');
    }
    setOffset(0);
  };

  const applyFilter = (filter: DbColumnFilter | null): void => {
    if (!filter) return;
    setFilters((current) => [...current.filter((entry) => entry.column !== filter.column), filter]);
    setOffset(0);
    setFilterPop(null);
  };

  const clearFilter = (column: string): void => {
    setFilters((current) => current.filter((entry) => entry.column !== column));
    setOffset(0);
    setFilterPop(null);
  };

  const toggleColumn = (name: string, show: boolean): void => {
    const next = new Set(hiddenColumns);
    if (show) next.delete(name);
    else {
      if (columns.length - next.size <= 1) return; // keep at least one column
      next.add(name);
    }
    setHiddenColumns(next);
    persistHidden(next);
  };

  const openRow = async (index: number): Promise<void> => {
    const rowId = rowsData?.rowIds[index] ?? null;
    setDetailOpen(true);
    setDetailRowId(rowId);
    setDetailError(null);
    setDetailRow(null);
    if (rowId === null || !table) {
      setDetailColumns(rowsData?.columns ?? []);
      setDetailRow(rowsData?.rows[index] ?? null);
      return;
    }
    setDetailLoading(true);
    try {
      const response = await fetchDbRow(table, rowId);
      setDetailColumns(response.columns);
      setDetailRow(response.row);
      setDetailError(response.row ? null : '삭제되었거나 더 이상 존재하지 않는 행입니다.');
    } catch (error) {
      setDetailError(error instanceof Error ? error.message : String(error));
    } finally {
      setDetailLoading(false);
    }
  };

  const runQuery = async (): Promise<void> => {
    if (queryRunning) return;
    setQueryRunning(true);
    setQueryError(null);
    try {
      const result = await runDbQuery(sql, 500);
      setQueryResult(result);
    } catch (error) {
      setQueryResult(null);
      setQueryError(error instanceof Error ? error.message : String(error));
    } finally {
      setQueryRunning(false);
    }
  };

  const totals = useMemo(() => {
    if (!info) return { tables: 0, rows: 0, bytes: 0 };
    return { tables: info.tables.length, rows: info.totalRows, bytes: info.fileSizeBytes };
  }, [info]);

  const currentTable: DbTableInfo | undefined = useMemo(
    () => info?.tables.find((entry) => entry.name === table),
    [info, table],
  );

  const totalForTable = rowsData?.total ?? currentTable?.rowCount ?? 0;
  const pageEnd = Math.min(offset + limit, totalForTable);
  const canPrev = offset > 0;
  const canNext = offset + limit < totalForTable;

  const hiddenCount = columns.length - visibleIndexes.length;
  const hasQuery = filters.length > 0 || search.length > 0;

  return (
    <div className="dbv">
      <section className="dbv-hero">
        <div className="dbv-hero-main">
          <div className="dbv-hero-title">
            <span className="dbv-hero-badge">READ ONLY</span>
            <h1>DB 뷰어</h1>
          </div>
          <p className="dbv-hero-sub">
            모니터링이 쌓아둔 로컬 SQLite 데이터를 직접 열람합니다. 조회 전용이며 어떤 쓰기도 발생하지 않습니다.
          </p>
          {info && (
            <div className="dbv-path">
              <code>{info.path}</code>
              <button
                type="button"
                className="dbv-mini-btn"
                onClick={() => {
                  void navigator.clipboard?.writeText(info.path);
                }}
              >
                경로 복사
              </button>
            </div>
          )}
        </div>
        <div className="dbv-hero-stats">
          <div className="dbv-stat">
            <span>파일 크기</span>
            <strong>{info ? formatBytes(totals.bytes) : '—'}</strong>
          </div>
          <div className="dbv-stat">
            <span>테이블</span>
            <strong>{info ? formatCount(totals.tables) : '—'}</strong>
          </div>
          <div className="dbv-stat">
            <span>총 행 수</span>
            <strong>{info ? formatCount(totals.rows) : '—'}</strong>
          </div>
          <div className="dbv-stat">
            <span>SQLite</span>
            <strong className="mono">{info?.sqliteVersion || '—'}</strong>
          </div>
          <div className="dbv-stat">
            <span>페이지</span>
            <strong className="mono">
              {info ? `${formatCount(info.pageCount)} × ${formatBytes(info.pageSize)}` : '—'}
            </strong>
          </div>
          <button
            type="button"
            className="dbv-refresh"
            onClick={() => {
              void loadInfo();
              setReloadTick((tick) => tick + 1);
            }}
          >
            <span aria-hidden="true">↻</span>
            <span>새로고침</span>
          </button>
        </div>
      </section>

      {infoError && (
        <div className="dbv-banner is-error">
          <strong>DB에 접근할 수 없습니다.</strong>
          <span>{infoError}</span>
        </div>
      )}

      <div className="dbv-layout">
        <aside className="dbv-tables" aria-label="테이블 목록">
          <div className="dbv-tables-head">
            <h2>테이블</h2>
            <span className="dbv-count-pill">{info ? info.tables.length : 0}</span>
          </div>
          <div className="dbv-table-list">
            {infoLoading && !info && <p className="dbv-empty">불러오는 중…</p>}
            {info?.tables.map((entry) => (
              <button
                key={entry.name}
                type="button"
                className={`dbv-table-item${entry.name === table ? ' is-active' : ''}`}
                onClick={() => selectTable(entry.name)}
              >
                <span className="dbv-table-row">
                  <span className="dbv-table-name mono">{entry.name}</span>
                  {entry.type === 'view' && <span className="dbv-tag">view</span>}
                </span>
                <span className="dbv-table-meta">
                  <span>{entry.rowCountExact ? `${formatCount(entry.rowCount)}행` : '행 수 불명'}</span>
                  <span>{entry.bytes === null ? '—' : formatBytes(entry.bytes)}</span>
                </span>
              </button>
            ))}
            {info && info.tables.length === 0 && <p className="dbv-empty">테이블이 없습니다.</p>}
          </div>
          {info && info.sidecars.length > 0 && (
            <div className="dbv-sidecars">
              <h3>보조 파일</h3>
              {info.sidecars.map((sidecar) => (
                <div key={sidecar.name} className="dbv-sidecar-row mono">
                  <span>{sidecar.name}</span>
                  <span>{formatBytes(sidecar.bytes)}</span>
                </div>
              ))}
            </div>
          )}
        </aside>

        <section className="dbv-panel">
          <div className="dbv-panel-head">
            <div className="dbv-panel-title">
              <h2 className="mono">{table ? briefTableName(info, table) : '테이블 선택'}</h2>
              {currentTable && (
                <span className="dbv-panel-sub">
                  {currentTable.type === 'table' ? '테이블' : '뷰'} · 컬럼 {columns.length}개
                  {hiddenCount > 0 ? ` (숨김 ${hiddenCount})` : ''} · {formatCount(totalForTable)}행
                  {currentTable.bytes !== null ? ` · ${formatBytes(currentTable.bytes)}` : ''}
                </span>
              )}
            </div>
            <div className="dbv-tabs" role="tablist" aria-label="DB 뷰어 탭">
              {(
                [
                  ['data', '데이터'],
                  ['schema', '스키마'],
                  ['sql', 'SQL 콘솔'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  className={`dbv-tab${tab === key ? ' is-active' : ''}`}
                  onClick={() => setTab(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {tab === 'data' && (
            <>
              <div className="dbv-toolbar">
                <label className="dbv-search">
                  <span aria-hidden="true">⌕</span>
                  <input
                    type="search"
                    value={searchInput}
                    onChange={(event) => onSearchChange(event.target.value)}
                    placeholder="모든 컬럼에서 검색 (부분 일치)"
                    aria-label="행 검색"
                    disabled={!table}
                  />
                </label>
                <label className="dbv-select">
                  <span>페이지 크기</span>
                  <select
                    value={limit}
                    onChange={(event) => {
                      setLimit(Number(event.target.value));
                      setOffset(0);
                    }}
                    disabled={!table}
                  >
                    {PAGE_SIZES.map((size) => (
                      <option key={size} value={size}>
                        {size}행
                      </option>
                    ))}
                  </select>
                </label>
                <label className="dbv-toggle">
                  <input
                    type="checkbox"
                    checked={autoRefresh}
                    onChange={(event) => setAutoRefresh(event.target.checked)}
                  />
                  <span>자동 갱신</span>
                </label>
                <div className="dbv-toolbar-right">
                  <button
                    type="button"
                    className="dbv-btn"
                    disabled={!table || columns.length === 0}
                    onClick={(event) =>
                      setColPop({
                        rect: event.currentTarget.getBoundingClientRect(),
                        element: event.currentTarget,
                      })
                    }
                  >
                    컬럼 {visibleIndexes.length}/{columns.length}
                  </button>
                  <a
                    className={`dbv-btn${table ? '' : ' is-disabled'}`}
                    href={table
                      ? getDbExportUrl(table, {
                        orderDir,
                        ...(orderBy ? { orderBy } : {}),
                        ...(search ? { search } : {}),
                        ...(filters.length > 0 ? { filters } : {}),
                      })
                      : '#'}
                    onClick={(event) => {
                      if (!table) event.preventDefault();
                    }}
                  >
                    CSV 내보내기
                  </a>
                  <button
                    type="button"
                    className="dbv-btn"
                    onClick={() => setReloadTick((tick) => tick + 1)}
                    disabled={!table}
                  >
                    ↻ 갱신
                  </button>
                </div>
              </div>

              {hasQuery && (
                <div className="dbv-chips-row">
                  <span className="dbv-chips-label">필터</span>
                  {search && (
                    <span className="dbv-filter-chip is-search">
                      전체 검색 “{search}”
                      <button
                        type="button"
                        aria-label="검색 해제"
                        onClick={() => {
                          setSearch('');
                          setSearchInput('');
                          setOffset(0);
                        }}
                      >
                        ✕
                      </button>
                    </span>
                  )}
                  {filters.map((filter) => (
                    <span key={filter.column} className="dbv-filter-chip">
                      {describeFilter(filter)}
                      <button
                        type="button"
                        aria-label={`${filter.column} 필터 해제`}
                        onClick={() => clearFilter(filter.column)}
                      >
                        ✕
                      </button>
                    </span>
                  ))}
                  <button
                    type="button"
                    className="dbv-mini-btn"
                    onClick={() => {
                      setFilters([]);
                      setSearch('');
                      setSearchInput('');
                      setOffset(0);
                    }}
                  >
                    전체 해제
                  </button>
                </div>
              )}

              {rowsError && <div className="dbv-banner is-error">{rowsError}</div>}

              <div className={`dbv-grid-area${rowsLoading ? ' is-loading' : ''}`}>
                <DataGrid
                  columns={columns.map((column) => column.name)}
                  rows={rowsData?.rows ?? []}
                  visible={visibleIndexes}
                  rowIds={rowsData?.rowIds ?? []}
                  orderBy={orderBy}
                  orderDir={orderDir}
                  onSort={onSort}
                  sortable
                  selectedRowId={detailRowId}
                  filterableColumns={filterableColumns}
                  activeFilterColumns={activeFilterColumns}
                  onOpenFilter={(column, rect, element) => setFilterPop({ column, rect, element })}
                  onRowClick={(index) => {
                    void openRow(index);
                  }}
                />
              </div>

              <div className="dbv-footer">
                <span className="dbv-footer-info">
                  {totalForTable === 0
                    ? '0행'
                    : `${formatCount(offset + 1)}–${formatCount(pageEnd)} / ${formatCount(totalForTable)}행`}
                  {rowsData ? ` · ${rowsData.durationMs}ms` : ''}
                  {hasQuery ? ' · 필터 적용' : ''}
                  {hiddenCount > 0 ? ` · 컬럼 ${hiddenCount}개 숨김` : ''}
                </span>
                <div className="dbv-pager">
                  <button type="button" className="dbv-btn" onClick={() => setOffset(0)} disabled={!canPrev}>
                    처음
                  </button>
                  <button
                    type="button"
                    className="dbv-btn"
                    onClick={() => setOffset(Math.max(0, offset - limit))}
                    disabled={!canPrev}
                  >
                    이전
                  </button>
                  <button
                    type="button"
                    className="dbv-btn"
                    onClick={() => setOffset(offset + limit)}
                    disabled={!canNext}
                  >
                    다음
                  </button>
                  <button
                    type="button"
                    className="dbv-btn"
                    onClick={() => {
                      const lastOffset = Math.max(0, Math.ceil(totalForTable / limit) * limit - limit);
                      setOffset(lastOffset);
                    }}
                    disabled={!canNext}
                  >
                    마지막
                  </button>
                </div>
              </div>
            </>
          )}

          {tab === 'schema' && (
            <div className="dbv-schema">
              {schemaError && <div className="dbv-banner is-error">{schemaError}</div>}
              {schema && (
                <>
                  <div className="dbv-schema-block">
                    <h3>DDL</h3>
                    <pre className="dbv-code">{schema.sql ?? '-- DDL이 없습니다 (SQLite 내부 테이블)'}</pre>
                  </div>
                  <div className="dbv-schema-block">
                    <h3>컬럼 ({schema.columns.length})</h3>
                    <div className="dbv-grid-wrap">
                      <table className="dbv-grid dbv-grid-compact">
                        <thead>
                          <tr>
                            <th>#</th>
                            <th>이름</th>
                            <th>타입</th>
                            <th>NOT NULL</th>
                            <th>PK</th>
                            <th>기본값</th>
                          </tr>
                        </thead>
                        <tbody>
                          {schema.columns.map((column, index) => (
                            <tr key={column.name}>
                              <td className="mono">{index + 1}</td>
                              <td className="mono dbv-strong">{column.name}</td>
                              <td className="mono">{column.type || 'ANY'}</td>
                              <td>{column.notNull ? '✓' : ''}</td>
                              <td>{column.primaryKey ? '✓' : ''}</td>
                              <td className="mono">{column.defaultValue ?? '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                  <div className="dbv-schema-block">
                    <h3>인덱스 ({schema.indexes.length})</h3>
                    {schema.indexes.length === 0 && <p className="dbv-empty">인덱스가 없습니다.</p>}
                    <ul className="dbv-list">
                      {schema.indexes.map((index) => (
                        <li key={index.name}>
                          <div className="dbv-index-head">
                            <span className="mono dbv-strong">{index.name}</span>
                            <span className="dbv-index-tags">
                              {index.unique && <span className="dbv-tag is-unique">UNIQUE</span>}
                              {index.origin === 'pk' && <span className="dbv-tag">PRIMARY KEY</span>}
                              {index.partial && <span className="dbv-tag">PARTIAL</span>}
                            </span>
                          </div>
                          <p className="dbv-index-cols mono">({index.columns.join(', ')})</p>
                          {index.sql && <pre className="dbv-code is-small">{index.sql}</pre>}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="dbv-schema-block">
                    <h3>외래키 ({schema.foreignKeys.length})</h3>
                    {schema.foreignKeys.length === 0 ? (
                      <p className="dbv-empty">외래키가 없습니다.</p>
                    ) : (
                      <ul className="dbv-list">
                        {schema.foreignKeys.map((fk, index) => (
                          <li key={`${fk.from}-${index}`}>
                            <p className="mono">
                              {fk.from} → {fk.table}.{fk.to ?? '(pk)'}
                            </p>
                            <p className="dbv-index-cols">
                              ON UPDATE {fk.onUpdate} · ON DELETE {fk.onDelete}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </>
              )}
              {!schema && !schemaError && <p className="dbv-empty">스키마를 불러오는 중…</p>}
            </div>
          )}

          {tab === 'sql' && (
            <div className="dbv-sql">
              <div className="dbv-sql-bar">
                <span className="dbv-sql-hint">
                  SELECT · WITH · VALUES · PRAGMA · EXPLAIN 만 실행됩니다. (Ctrl/⌘ + Enter)
                </span>
                <button
                  type="button"
                  className="dbv-btn is-primary"
                  onClick={() => {
                    void runQuery();
                  }}
                  disabled={queryRunning}
                >
                  {queryRunning ? '실행 중…' : '▶ 실행'}
                </button>
              </div>
              <textarea
                className="dbv-sql-input mono"
                value={sql}
                spellCheck={false}
                onChange={(event) => setSql(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                    event.preventDefault();
                    void runQuery();
                  }
                }}
                aria-label="SQL 입력"
              />
              <div className="dbv-sql-examples">
                <span>예시</span>
                {SQL_EXAMPLES.map((example) => (
                  <button
                    key={example.label}
                    type="button"
                    className="dbv-chip"
                    onClick={() => {
                      setSql(example.sql);
                      setQueryError(null);
                    }}
                  >
                    {example.label}
                  </button>
                ))}
              </div>

              {queryError && (
                <div className="dbv-banner is-error">
                  <strong>쿼리를 실행할 수 없습니다.</strong>
                  <span className="mono">{queryError}</span>
                </div>
              )}

              {queryResult && (
                <div className="dbv-sql-result">
                  <div className="dbv-footer">
                    <span className="dbv-footer-info">
                      {formatCount(queryResult.rowCount)}행
                      {queryResult.truncated ? ` (최대 ${formatCount(queryResult.limit)}행까지만 표시)` : ''} ·{' '}
                      {queryResult.durationMs}ms
                    </span>
                  </div>
                  <div className="dbv-grid-area">
                    <DataGrid columns={queryResult.columns} rows={queryResult.rows} />
                  </div>
                </div>
              )}

              {!queryResult && !queryError && (
                <p className="dbv-empty">쿼리를 실행하면 결과가 여기에 표시됩니다.</p>
              )}
            </div>
          )}
        </section>
      </div>

      {filterPop && (
        <FloatingPanel
          anchorRect={filterPop.rect}
          anchorElement={filterPop.element}
          width={300}
          onClose={() => setFilterPop(null)}
        >
          <ColumnFilterEditor
            column={columns.find((column) => column.name === filterPop.column) ?? {
              name: filterPop.column,
              type: '',
              notNull: false,
              primaryKey: false,
              defaultValue: null,
            }}
            current={filters.find((filter) => filter.column === filterPop.column)}
            onApply={applyFilter}
            onClear={() => clearFilter(filterPop.column)}
          />
        </FloatingPanel>
      )}

      {colPop && (
        <FloatingPanel
          anchorRect={colPop.rect}
          anchorElement={colPop.element}
          width={320}
          onClose={() => setColPop(null)}
        >
          <ColumnManager
            columns={columns}
            hidden={hiddenColumns}
            onToggle={toggleColumn}
            onShowAll={() => {
              const next = new Set<string>();
              setHiddenColumns(next);
              persistHidden(next);
            }}
            onHideAll={() => {
              const next = new Set(columns.slice(1).map((column) => column.name));
              setHiddenColumns(next);
              persistHidden(next);
            }}
            onReset={() => {
              const next = new Set<string>();
              setHiddenColumns(next);
              persistHidden(next);
            }}
          />
        </FloatingPanel>
      )}

      {detailOpen && (
        <RowDetailDrawer
          table={table}
          rowId={detailRowId}
          columns={detailColumns}
          row={detailRow}
          loading={detailLoading}
          error={detailError}
          onClose={() => {
            setDetailOpen(false);
            setDetailRowId(null);
          }}
        />
      )}
    </div>
  );
}
