import type { Env } from '../env';
import { randomId } from './crypto';
import { nowInTimezone } from './time';

/**
 * Đồng bộ doanh thu từ TwoDigital AutoPay (web riêng). Khách của nhân viên sale nào bên AutoPay
 * thì doanh thu tính cho nhân viên đó, khớp theo mã nhân viên (không phân biệt hoa thường).
 * Phần AutoPay lưu ở revenues.autopay_amount; revenues.amount = MAX(0, manual_amount + autopay_amount − cost_amount).
 */
export const AUTOPAY_SOURCE = 'TWODIGITAL_AUTOPAY';
export const AUTOPAY_KEY_SETTING = 'autopay_sync_key';
export const AUTOPAY_URL_SETTING = 'autopay_url';
/** Admin Panel AutoPay (chuyển tiếp /integrations/ sang API Worker). Đổi được trong Cài đặt. */
export const DEFAULT_AUTOPAY_URL = 'https://twodigital-admin.hnmv210595.workers.dev';

export const AUTOPAY_METRICS = ['SERVICE_FEE', 'CONVERTED', 'TOTAL_PAYMENT'] as const;
export type AutopayMetric = (typeof AUTOPAY_METRICS)[number];
/** Số dùng làm doanh thu: phí dịch vụ, theo xác nhận của người dùng (2026-12-02). */
export const DEFAULT_AUTOPAY_METRIC: AutopayMetric = 'SERVICE_FEE';

export interface AutopayCustomer {
  customerCode: string;
  name: string;
  /** Nguồn khách bên AutoPay (SELF, COMPANY_ADS, COMPANY_DATA, REFERRAL) hoặc null. */
  source?: string | null;
  depositCount: number;
  convertedAmountVnd: number;
  serviceFeeVnd: number;
  totalPaymentVnd: number;
}
export interface AutopayEmployee extends Omit<AutopayCustomer, 'customerCode' | 'name' | 'source'> {
  employeeCode: string;
  customers: AutopayCustomer[];
}

export function metricValue(row: Omit<AutopayCustomer, 'customerCode' | 'name' | 'source'>, metric: AutopayMetric): number {
  if (metric === 'CONVERTED') return row.convertedAmountVnd;
  if (metric === 'TOTAL_PAYMENT') return row.totalPaymentVnd;
  return row.serviceFeeVnd;
}

export interface SyncPlanItem {
  employeeId: string;
  employeeCode: string;
  amount: number;
  detail: string;
}

/** Ghép số AutoPay với nhân viên theo mã. Mã không có bên web nhân sự trả về trong `unmatched`. */
export function planAutopaySync(
  employees: Array<{ id: string; employee_code: string }>,
  autopay: AutopayEmployee[],
  metric: AutopayMetric,
): { items: SyncPlanItem[]; unmatched: string[] } {
  const byCode = new Map(employees.map((e) => [e.employee_code.toUpperCase(), e]));
  const merged = new Map<string, SyncPlanItem & { customers: AutopayCustomer[] }>();
  const unmatched: string[] = [];
  for (const a of autopay) {
    const emp = byCode.get(a.employeeCode.toUpperCase());
    if (!emp) {
      unmatched.push(a.employeeCode);
      continue;
    }
    const cur = merged.get(emp.id) ?? { employeeId: emp.id, employeeCode: emp.employee_code, amount: 0, detail: '', customers: [] };
    cur.amount += metricValue(a, metric);
    cur.customers.push(...a.customers);
    merged.set(emp.id, cur);
  }
  const items = [...merged.values()].map(({ customers, ...rest }) => ({
    ...rest,
    detail: JSON.stringify({
      metric,
      customers: customers.map((c) => ({
        code: c.customerCode,
        name: c.name,
        source: c.source ?? null,
        deposits: c.depositCount,
        amount: metricValue(c, metric),
      })),
    }),
  }));
  return { items, unmatched };
}

async function readSetting(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare('SELECT value FROM system_settings WHERE key = ?').bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

/** Doanh thu AutoPay = phí dịch vụ (người dùng xác nhận 2026-12-02: hoa hồng = (phí dịch vụ − chi phí) × %). */
export async function autopayConfig(db: D1Database): Promise<{ key: string | null; url: string; metric: AutopayMetric }> {
  const [key, url] = await Promise.all([readSetting(db, AUTOPAY_KEY_SETTING), readSetting(db, AUTOPAY_URL_SETTING)]);
  return {
    key: key && key.trim() ? key.trim() : null,
    url: (url && url.trim() ? url.trim() : DEFAULT_AUTOPAY_URL).replace(/\/+$/, ''),
    metric: DEFAULT_AUTOPAY_METRIC,
  };
}

export interface SyncResult {
  year: number;
  month: number;
  metric: AutopayMetric;
  updated: Array<{ employee_code: string; amount: number }>;
  cleared: number;
  unmatched: string[];
  skipped_locked: string[];
}

export class AutopaySyncError extends Error {}

/** Lấy số từ AutoPay qua service binding và ghi vào revenues. Kỳ lương đã khóa thì bỏ qua. */
export async function syncAutopayRevenue(env: Env, year: number, month: number): Promise<SyncResult> {
  const db = env.DB;
  const { key, url, metric } = await autopayConfig(db);
  if (!key) throw new AutopaySyncError('Chưa nhập khóa kết nối AutoPay trong Cài đặt');

  // Có service binding AUTOPAY thì gọi thẳng API Worker; không thì gọi qua địa chỉ Admin Panel AutoPay.
  const req = new Request(`${env.AUTOPAY ? 'https://autopay.internal' : url}/integrations/hr/sales-revenue?year=${year}&month=${month}`, {
    headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
  });
  let res: Response;
  try {
    res = env.AUTOPAY ? await env.AUTOPAY.fetch(req) : await fetch(req);
  } catch (e) {
    throw new AutopaySyncError(`Không kết nối được AutoPay (${url}): ${String(e)}`);
  }
  if (res.status === 401) throw new AutopaySyncError('Khóa kết nối AutoPay không đúng hoặc đã bị thay');
  if (!res.ok) throw new AutopaySyncError(`AutoPay trả lỗi ${res.status}`);
  const body = (await res.json()) as { employees?: AutopayEmployee[] };
  const autopay = Array.isArray(body.employees) ? body.employees : [];

  const { results: employees } = await db
    .prepare('SELECT id, employee_code FROM employees')
    .all<{ id: string; employee_code: string }>();
  const { results: locked } = await db
    .prepare(`SELECT employee_id FROM payrolls WHERE year = ? AND month = ? AND status = 'LOCKED'`)
    .bind(year, month)
    .all<{ employee_id: string }>();
  const lockedIds = new Set((locked ?? []).map((r) => r.employee_id));

  const plan = planAutopaySync(employees ?? [], autopay, metric);
  const now = nowInTimezone();
  const items = plan.items.filter((i) => !lockedIds.has(i.employeeId));
  const skippedLocked = plan.items.filter((i) => lockedIds.has(i.employeeId)).map((i) => i.employeeCode);

  const stmts: D1PreparedStatement[] = items.map((i) =>
    db
      .prepare(
        `INSERT INTO revenues (id, employee_id, year, month, amount, manual_amount, autopay_amount, autopay_detail, autopay_synced_at, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, ?, ?)
         ON CONFLICT(employee_id, year, month) DO UPDATE SET
           autopay_amount = excluded.autopay_amount,
           amount = MAX(0, revenues.manual_amount + excluded.autopay_amount - revenues.cost_amount),
           autopay_detail = excluded.autopay_detail,
           autopay_synced_at = excluded.autopay_synced_at,
           updated_at = excluded.updated_at`,
      )
      .bind(randomId(), i.employeeId, year, month, i.amount, i.amount, i.detail, now, now, now),
  );

  // Nhân viên không còn doanh thu AutoPay trong tháng (ví dụ khách chuyển sang sale khác): đưa phần AutoPay về 0.
  const keep = items.map((i) => i.employeeId);
  const lockedList = [...lockedIds];
  const excluded = [...keep, ...lockedList];
  const placeholders = excluded.map(() => '?').join(',');
  const clearSql = `UPDATE revenues SET autopay_amount = 0, amount = MAX(0, manual_amount - cost_amount), autopay_detail = NULL, autopay_synced_at = ?, updated_at = ?
     WHERE year = ? AND month = ? AND autopay_amount <> 0${excluded.length ? ` AND employee_id NOT IN (${placeholders})` : ''}`;
  stmts.push(db.prepare(clearSql).bind(now, now, year, month, ...excluded));

  const out = await db.batch(stmts);
  const cleared = out[out.length - 1]?.meta?.changes ?? 0;

  return {
    year,
    month,
    metric,
    updated: items.map((i) => ({ employee_code: i.employeeCode, amount: i.amount })),
    cleared,
    unmatched: plan.unmatched,
    skipped_locked: skippedLocked,
  };
}
