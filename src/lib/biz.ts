import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { BizRole } from '@shared/biz';

export { LABELS, PLATFORMS, CUSTOMER_STATUSES, TRANSACTION_STATUSES, previousPeriod as previousPeriodOf, nextPeriod as nextPeriodOf } from '@shared/biz';

export interface BizPermissions {
  manage_policy: boolean;
  manage_sources: boolean;
  confirm_source: boolean;
  confirm_revenue: boolean;
  calculate_commission: boolean;
  approve_commission: boolean;
  lock_commission: boolean;
  pay_commission: boolean;
  create_adjustment: boolean;
  approve_adjustment: boolean;
  manage_ads_budget: boolean;
  approve_ads_expense: boolean;
  manage_payroll_items: boolean;
  view_admin_dashboard: boolean;
  view_all: boolean;
}

export interface BizMe {
  role: BizRole;
  role_label: string;
  employee_id: string | null;
  employee_name: string | null;
  permissions: BizPermissions;
}

/** Role used only to show/hide UI. The API re-checks every permission server-side. */
export function useBizRole(): BizRole {
  const { user } = useAuth();
  if (user?.role === 'ADMIN') return 'ADMIN';
  const r = user?.employee?.biz_role;
  return r === 'ACCOUNTANT' || r === 'LEADER' ? r : 'STAFF';
}

let meCache: Promise<BizMe> | null = null;
export function useBizMe() {
  const [me, setMe] = useState<BizMe | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    meCache ??= api<{ data: BizMe }>('/api/biz/me').then((r) => r.data);
    meCache.then(setMe).catch((e) => {
      meCache = null;
      setError(e instanceof Error ? e.message : 'Lỗi tải quyền');
    });
  }, []);
  return { me, error };
}
export function resetBizMeCache() {
  meCache = null;
}

/** Fetch JSON with loading / error state. Re-runs when `url` changes. */
export function useApi<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(Boolean(url));
  const [error, setError] = useState('');
  const seq = useRef(0);
  const reload = useCallback(async () => {
    if (!url) return;
    const id = ++seq.current;
    setLoading(true);
    try {
      const res = await api<T>(url);
      if (id === seq.current) {
        setData(res);
        setError('');
      }
    } catch (e) {
      if (id === seq.current) setError(e instanceof Error ? e.message : 'Lỗi tải dữ liệu');
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, [url]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, loading, error, reload, setData };
}

export function currentPeriod(): string {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit' });
  const parts = fmt.formatToParts(new Date());
  return `${parts.find((p) => p.type === 'year')?.value}-${parts.find((p) => p.type === 'month')?.value}`;
}

export function todayIso(): string {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return fmt.format(new Date());
}

/** 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:mm:ss' → 'DD/MM/YYYY' */
export function formatDate(v: string | null | undefined): string {
  if (!v) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (!m) return v;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

export function formatDateTime(v: string | null | undefined): string {
  if (!v) return '—';
  return `${formatDate(v)} ${v.slice(11, 16)}`;
}

/** 'YYYY-MM' → 'MM/YYYY' */
export function formatPeriod(p: string | null | undefined): string {
  if (!p) return '—';
  const m = /^(\d{4})-(\d{2})$/.exec(p);
  return m ? `${m[2]}/${m[1]}` : p;
}

/** basis points → '7,5%' */
export function formatBp(bp: number | null | undefined): string {
  if (bp == null) return '—';
  return `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(bp / 100)}%`;
}

/** '7,5' | '7.5' → 750 */
export function percentToBp(v: string | number): number {
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
  return Math.round(n * 100);
}

/** Parse a VNĐ input that may contain dots/commas/spaces. */
export function parseMoney(v: string | number): number {
  if (typeof v === 'number') return Math.round(v);
  const digits = v.replace(/[^\d-]/g, '');
  return digits ? Math.round(Number(digits)) : 0;
}

export function periodOptions(count = 24): string[] {
  const cur = currentPeriod();
  let y = Number(cur.slice(0, 4));
  let m = Number(cur.slice(5, 7)) + 1; // include next month
  if (m > 12) {
    m = 1;
    y++;
  }
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m--;
    if (m === 0) {
      m = 12;
      y--;
    }
  }
  return out;
}

export function errMsg(e: unknown, fallback = 'Có lỗi xảy ra'): string {
  return e instanceof Error ? e.message : fallback;
}

export function qs(params: Record<string, string | number | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== '' && v != null) sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}
