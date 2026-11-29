import { useMemo, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronsUpDown, FileSpreadsheet, FileText } from 'lucide-react';
import { Button, EmptyState, ErrorState, Input, Label, LoadingState, Select } from '@/components/ui';
import { cn, formatVnd } from '@/lib/utils';
import { formatPeriod, parseMoney, periodOptions } from '@/lib/biz';
import { exportXlsx, printPdf, type ExportColumn } from '@/lib/export';
import { useToast } from '@/components/toast';

/** Gold/onyx header for module pages. */
export function BizHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 overflow-hidden rounded-2xl border border-gold-300/40 bg-gradient-to-r from-onyx-900 via-onyx-800 to-onyx-700 p-5 text-silver-100 shadow-sm">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gold-300">
            TWO DIGITAL · Kinh doanh &amp; Hoa hồng
          </p>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-white sm:text-3xl">{title}</h1>
          {description ? <p className="mt-1 text-sm text-silver-200/80">{description}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2 text-ink">{actions}</div> : null}
      </div>
    </div>
  );
}

export function GoldButton({ className, ...props }: React.ComponentProps<typeof Button>) {
  return (
    <Button
      className={cn(
        'bg-gold-500 text-onyx-900 hover:bg-gold-400 dark:bg-gold-500 dark:text-onyx-900 dark:hover:bg-gold-400',
        className,
      )}
      {...props}
    />
  );
}

export function StatCard({
  label,
  value,
  hint,
  tone = 'default',
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: 'default' | 'gold' | 'dark';
}) {
  return (
    <div
      className={cn(
        'rounded-2xl border p-4 shadow-sm',
        tone === 'gold' && 'border-gold-300 bg-gold-50 dark:border-gold-700 dark:bg-gold-900/30',
        tone === 'dark' && 'border-onyx-700 bg-onyx-900 text-silver-100',
        tone === 'default' && 'border-line/80 bg-white/80 dark:border-brand-800 dark:bg-brand-950/40',
      )}
    >
      <p
        className={cn(
          'text-[11px] font-semibold uppercase tracking-wide',
          tone === 'dark' ? 'text-gold-300' : 'text-muted dark:text-silver-400',
        )}
      >
        {label}
      </p>
      <p className="mt-2 text-xl font-semibold tracking-tight">{value}</p>
      {hint ? <p className="mt-1 text-xs text-muted dark:text-silver-400">{hint}</p> : null}
    </div>
  );
}

export function ProgressBar({ value, max, label }: { value: number; max: number; label?: ReactNode }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 100;
  return (
    <div>
      {label ? <div className="mb-1 flex justify-between text-xs text-muted dark:text-silver-400">{label}</div> : null}
      <div className="h-2.5 w-full overflow-hidden rounded-full bg-silver-200 dark:bg-onyx-700">
        <div
          className="h-full rounded-full bg-gradient-to-r from-gold-600 to-gold-300 transition-all"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

export function PeriodSelect({
  value,
  onChange,
  className,
  allowEmpty,
}: {
  value: string;
  onChange: (v: string) => void;
  className?: string;
  allowEmpty?: string;
}) {
  const opts = periodOptions(36);
  if (value && !opts.includes(value)) opts.unshift(value);
  return (
    <Select className={cn('w-36', className)} value={value} onChange={(e) => onChange(e.target.value)} aria-label="Kỳ">
      {allowEmpty ? <option value="">{allowEmpty}</option> : null}
      {opts.map((p) => (
        <option key={p} value={p}>
          Tháng {formatPeriod(p)}
        </option>
      ))}
    </Select>
  );
}

/** Money input that shows thousands separators and returns an integer VNĐ. */
export function MoneyInput({
  value,
  onChange,
  ...rest
}: {
  value: number;
  onChange: (v: number) => void;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? (value ? new Intl.NumberFormat('vi-VN').format(value) : '');
  return (
    <Input
      inputMode="numeric"
      value={shown}
      onChange={(e) => {
        setText(e.target.value);
        onChange(Math.max(0, parseMoney(e.target.value)));
      }}
      onBlur={() => setText(null)}
      placeholder="0"
      {...rest}
    />
  );
}

export function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <Label>{label}</Label>
      {children}
    </div>
  );
}

export function Money({ v, className }: { v: number | null | undefined; className?: string }) {
  return <span className={cn('whitespace-nowrap tabular-nums', className)}>{formatVnd(v ?? 0)}</span>;
}

const TONES: Record<string, string> = {
  success: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  warning: 'bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
  danger: 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300',
  gold: 'bg-gold-100 text-gold-800 dark:bg-gold-900/60 dark:text-gold-200',
  neutral: 'bg-silver-100 text-onyx-700 dark:bg-onyx-700 dark:text-silver-200',
  dark: 'bg-onyx-800 text-gold-200',
};

const STATUS_TONE: Record<string, keyof typeof TONES> = {
  CONFIRMED: 'success',
  APPROVED: 'success',
  PAID: 'success',
  COMPLETED: 'success',
  CLOSED: 'success',
  ACTIVE: 'success',
  PENDING: 'warning',
  PENDING_APPROVAL: 'warning',
  PARTIAL: 'warning',
  DRAFT: 'neutral',
  UNPAID: 'neutral',
  NEW: 'neutral',
  LOCKED: 'dark',
  REJECTED: 'danger',
  CANCELLED: 'danger',
  REFUNDED: 'danger',
  FAILED: 'danger',
  REVOKED: 'danger',
  PAUSED: 'warning',
};

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  return (
    <span className={cn('inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium', TONES[STATUS_TONE[status] ?? 'gold'])}>
      {label ?? status}
    </span>
  );
}

export interface Column<T> {
  key: string;
  label: string;
  /** For sorting + export; defaults to row[key] */
  value?: (row: T) => string | number | null | undefined;
  render?: (row: T) => ReactNode;
  type?: ExportColumn['type'];
  className?: string;
  sortable?: boolean;
  /** Exclude from export (action columns) */
  noExport?: boolean;
}

/** Client-side table: search, sort, pagination, Excel/PDF export of the filtered rows. */
export function DataTable<T extends Record<string, unknown>>({
  rows,
  columns,
  loading,
  error,
  searchKeys,
  pageSize = 20,
  emptyTitle = 'Chưa có dữ liệu',
  emptyDescription,
  exportTitle,
  toolbar,
  rowKey,
}: {
  rows: T[];
  columns: Column<T>[];
  loading?: boolean;
  error?: string;
  searchKeys?: string[];
  pageSize?: number;
  emptyTitle?: string;
  emptyDescription?: string;
  exportTitle?: string;
  toolbar?: ReactNode;
  rowKey?: (row: T) => string;
}) {
  const toast = useToast();
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const [page, setPage] = useState(1);

  const valueOf = (row: T, col: Column<T>) => (col.value ? col.value(row) : (row[col.key] as string | number | null));

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    let out = rows;
    if (term) {
      const keys = searchKeys ?? columns.map((c) => c.key);
      out = rows.filter((r) => keys.some((k) => String(r[k] ?? '').toLowerCase().includes(term)));
    }
    if (sort) {
      const col = columns.find((c) => c.key === sort.key);
      if (col) {
        out = [...out].sort((a, b) => {
          const va = valueOf(a, col);
          const vb = valueOf(b, col);
          if (va == null) return 1;
          if (vb == null) return -1;
          if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * sort.dir;
          return String(va).localeCompare(String(vb), 'vi') * sort.dir;
        });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, q, sort, columns, searchKeys]);

  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const cur = Math.min(page, pages);
  const visible = filtered.slice((cur - 1) * pageSize, cur * pageSize);

  function doExport(kind: 'xlsx' | 'pdf') {
    const cols = columns.filter((c) => !c.noExport);
    const report = {
      title: exportTitle ?? 'Bao cao',
      columns: cols.map((c) => ({ key: c.key, label: c.label, type: c.type })),
      rows: filtered.map((r) => Object.fromEntries(cols.map((c) => [c.key, valueOf(r, c)]))),
    };
    try {
      if (kind === 'xlsx') exportXlsx(report);
      else printPdf(report);
    } catch (e) {
      toast.push(e instanceof Error ? e.message : 'Lỗi xuất file', 'error');
    }
  }

  return (
    <div>
      <div className="mb-3 flex flex-col gap-2 lg:flex-row lg:items-center">
        <Input
          className="lg:max-w-xs"
          placeholder="Tìm kiếm..."
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <div className="flex flex-1 flex-wrap items-center gap-2">{toolbar}</div>
        {exportTitle ? (
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => doExport('xlsx')} disabled={!filtered.length}>
              <FileSpreadsheet size={14} /> Excel
            </Button>
            <Button size="sm" variant="secondary" onClick={() => doExport('pdf')} disabled={!filtered.length}>
              <FileText size={14} /> PDF
            </Button>
          </div>
        ) : null}
      </div>

      {error ? <ErrorState message={error} /> : null}
      {loading && !rows.length ? <LoadingState /> : null}
      {!loading && !error && filtered.length === 0 ? (
        <EmptyState title={emptyTitle} description={emptyDescription} />
      ) : null}

      {filtered.length > 0 ? (
        <>
          <div className={cn('overflow-x-auto rounded-xl border border-line dark:border-onyx-700', loading && 'opacity-60')}>
            <table className="min-w-full text-left text-sm">
              <thead className="bg-onyx-900 text-xs uppercase text-gold-200">
                <tr>
                  {columns.map((c) => (
                    <th key={c.key} className={cn('whitespace-nowrap px-3 py-2 font-semibold', c.className)}>
                      {c.sortable === false || c.noExport ? (
                        c.label
                      ) : (
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 hover:text-white"
                          onClick={() =>
                            setSort((s) => (s?.key === c.key ? { key: c.key, dir: s.dir === 1 ? -1 : 1 } : { key: c.key, dir: 1 }))
                          }
                        >
                          {c.label}
                          {sort?.key === c.key ? (
                            sort.dir === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />
                          ) : (
                            <ChevronsUpDown size={12} className="opacity-40" />
                          )}
                        </button>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visible.map((row, i) => (
                  <tr
                    key={rowKey ? rowKey(row) : String(row.id ?? i)}
                    className="border-t border-line hover:bg-gold-50/40 dark:border-onyx-700 dark:hover:bg-onyx-800/60"
                  >
                    {columns.map((c) => (
                      <td key={c.key} className={cn('px-3 py-2 align-top', c.type === 'money' && 'text-right', c.className)}>
                        {c.render
                          ? c.render(row)
                          : c.type === 'money'
                            ? <Money v={Number(valueOf(row, c) ?? 0)} />
                            : (valueOf(row, c) ?? '—')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex items-center justify-between text-sm text-muted dark:text-silver-400">
            <span>
              {filtered.length} dòng · trang {cur}/{pages}
            </span>
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" disabled={cur <= 1} onClick={() => setPage(cur - 1)}>
                Trước
              </Button>
              <Button size="sm" variant="secondary" disabled={cur >= pages} onClick={() => setPage(cur + 1)}>
                Sau
              </Button>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

/** Simple tab bar. */
export function Tabs<K extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: Array<{ key: K; label: string }>;
  value: K;
  onChange: (k: K) => void;
}) {
  return (
    <div className="mb-4 flex flex-wrap gap-1 rounded-xl border border-line bg-white/70 p-1 dark:border-onyx-700 dark:bg-onyx-900/50">
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          onClick={() => onChange(t.key)}
          className={cn(
            'rounded-lg px-3 py-1.5 text-sm font-medium transition',
            value === t.key
              ? 'bg-onyx-900 text-gold-200 shadow-sm dark:bg-gold-500 dark:text-onyx-900'
              : 'text-muted hover:bg-gold-50 dark:text-silver-300 dark:hover:bg-onyx-800',
          )}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function EstimateNotice() {
  return (
    <div className="mb-4 rounded-xl border border-gold-300 bg-gold-50 px-4 py-2 text-sm text-gold-800 dark:border-gold-700 dark:bg-gold-900/30 dark:text-gold-200">
      Hoa hồng và thưởng KPI hiển thị là <b>tạm tính</b>, có thể thay đổi cho đến khi Admin chốt kỳ.
    </div>
  );
}
