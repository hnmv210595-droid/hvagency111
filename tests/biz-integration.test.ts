/**
 * Integration tests: real Hono app + real SQL migrations on SQLite (D1-compatible shim).
 * Covers the TWO DIGITAL commission workflow end-to-end, RBAC and payroll integration.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import app from '../worker/app';
import { hashPassword, randomId } from '../worker/lib/crypto';
import { nowInTimezone } from '../worker/lib/time';
import { PayrollCalculationService } from '../shared/PayrollCalculationService';
import { D1Shim } from './helpers/d1-sqlite';

const COMPANY_IP = '115.76.54.149';
const d1 = new D1Shim();
const env = {
  DB: d1 as unknown as D1Database,
  SESSION_SECRET: 'test-secret-0123456789',
  COMPANY_IP,
  TIMEZONE: 'Asia/Ho_Chi_Minh',
};

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function call(cookie: string | null, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { 'cf-connecting-ip': COMPANY_IP };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.request(
    path,
    { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined },
    env,
  );
  const text = await res.text();
  let json: Json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, headers: res.headers };
}

async function login(username: string, password: string) {
  const res = await call(null, 'POST', '/api/auth/login', { username, password });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  const setCookie = res.headers.get('set-cookie') ?? '';
  return setCookie.split(';')[0]!;
}

const PASS = 'Password!234';
let admin = '';
let accountant = '';
let ctv = '';
let ctv2 = '';
let staffSalary = '';
const ids: Record<string, string> = {};

async function createEmployee(code: string, extra: Json = {}) {
  const res = await call(admin, 'POST', '/api/employees', {
    employee_code: code,
    name: `NV ${code}`,
    username: code.toLowerCase(),
    base_salary: 0,
    commission_rate: 0,
    password: PASS,
    ...extra,
  });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.data.id as string;
}

async function setBiz(id: string, income_type: string, biz_role = 'STAFF', allowance = 0) {
  const res = await call(admin, 'PUT', `/api/biz/employees/${id}`, { income_type, biz_role, allowance, leader_id: null });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
}

const SRC = { SELF: 'src_self', ADS: 'src_company_ads', DATA: 'src_company_data', REF: 'src_referral' };

/** Customer + approved transaction + confirmed payment for `owner` in `period`. */
async function sale(ownerCookie: string, source: string, amount: number, date: string, opts: Json = {}) {
  const cu = await call(ownerCookie, 'POST', '/api/biz/customers?force=1', {
    name: `KH ${randomId().slice(0, 6)}`,
    source_id: source,
    platform: 'FACEBOOK',
  });
  expect(cu.status, JSON.stringify(cu.json)).toBe(201);
  const tx = await call(ownerCookie, 'POST', '/api/biz/transactions', {
    customer_id: cu.json.data.id,
    transaction_type: opts.type ?? 'NEW',
    contract_value: opts.contract ?? amount,
  });
  expect(tx.status, JSON.stringify(tx.json)).toBe(201);
  const ap = await call(admin, 'POST', `/api/biz/transactions/${tx.json.data.id}/approve`);
  expect(ap.status, JSON.stringify(ap.json)).toBe(200);
  const pay = await call(ownerCookie, 'POST', '/api/biz/payments', {
    transaction_id: tx.json.data.id,
    payment_date: date,
    amount,
    ads_pass_through: opts.pass ?? 0,
    reference_code: opts.ref ?? null,
  });
  expect(pay.status, JSON.stringify(pay.json)).toBe(201);
  const cf = await call(accountant, 'POST', `/api/biz/payments/${pay.json.data.id}/confirm`);
  expect(cf.status, JSON.stringify(cf.json)).toBe(200);
  return { customerId: cu.json.data.id as string, transactionId: tx.json.data.id as string, paymentId: pay.json.data.id as string };
}

beforeAll(async () => {
  d1.applyMigrations();
  const ts = nowInTimezone();
  const adminId = randomId();
  await d1
    .prepare(
      `INSERT INTO users (id, username, email, password_hash, role, status, employee_id, created_at, updated_at)
       VALUES (?, 'admin', NULL, ?, 'ADMIN', 'ACTIVE', NULL, ?, ?)`,
    )
    .bind(adminId, await hashPassword(PASS), ts, ts)
    .run();
  admin = await login('admin', PASS);

  ids.acc = await createEmployee('ACC01');
  await setBiz(ids.acc, 'SALARY', 'ACCOUNTANT');
  ids.ctv = await createEmployee('CTV01');
  await setBiz(ids.ctv, 'COMMISSION_ONLY');
  ids.ctv2 = await createEmployee('CTV02');
  await setBiz(ids.ctv2, 'COMMISSION_ONLY');
  ids.sal = await createEmployee('NV01', { base_salary: 10_000_000, commission_rate: 2 });

  accountant = await login('acc01', PASS);
  ctv = await login('ctv01', PASS);
  ctv2 = await login('ctv02', PASS);
  staffSalary = await login('nv01', PASS);
});

describe('Spec example 1 — CTV SELF 80M (full workflow)', () => {
  const P = '2026-01';

  it('employee cannot self-confirm revenue', async () => {
    const cu = await call(ctv, 'POST', '/api/biz/customers', { name: 'Shop A', source_id: SRC.SELF, phone: '0900000001' });
    const tx = await call(ctv, 'POST', '/api/biz/transactions', { customer_id: cu.json.data.id, transaction_type: 'NEW', contract_value: 80_000_000 });
    const pay = await call(ctv, 'POST', '/api/biz/payments', { transaction_id: tx.json.data.id, payment_date: '2026-01-10', amount: 80_000_000, reference_code: 'FT-0001' });
    expect(pay.status).toBe(201);
    expect((await call(ctv, 'POST', `/api/biz/payments/${pay.json.data.id}/confirm`)).status).toBe(403);
    expect((await call(ctv, 'POST', `/api/biz/transactions/${tx.json.data.id}/approve`)).status).toBe(403);
    expect((await call(ctv, 'POST', '/api/biz/commissions/calculate', { period: P })).status).toBe(403);

    // Not counted until source approved + payment confirmed
    let prev = await call(ctv, 'GET', `/api/biz/commissions/preview?period=${P}`);
    expect(prev.json.data.commissionAmount).toBe(0);

    await call(admin, 'POST', `/api/biz/transactions/${tx.json.data.id}/approve`);
    await call(accountant, 'POST', `/api/biz/payments/${pay.json.data.id}/confirm`);
    prev = await call(ctv, 'GET', `/api/biz/commissions/preview?period=${P}`);
    expect(prev.json.data.commissionAmount).toBe(12_000_000);
    expect(prev.json.data.kpiBonus).toBe(500_000);
    expect(prev.json.data.totalIncome).toBe(12_500_000);
    ids.tx1 = tx.json.data.id;
  });

  it('duplicate reference code is rejected', async () => {
    const res = await call(ctv, 'POST', '/api/biz/payments', { transaction_id: ids.tx1, payment_date: '2026-01-11', amount: 1_000_000, reference_code: 'ft-0001' });
    expect(res.status).toBe(409);
  });

  it('calculate is idempotent (re-run creates no duplicate)', async () => {
    expect((await call(accountant, 'POST', '/api/biz/commissions/calculate', { period: P })).status).toBe(200);
    expect((await call(accountant, 'POST', '/api/biz/commissions/calculate', { period: P })).status).toBe(200);
    const list = await call(admin, 'GET', `/api/biz/commissions?period=${P}&employee_id=${ids.ctv}`);
    expect(list.json.data).toHaveLength(1);
    expect(list.json.data[0].commission_amount).toBe(12_000_000);
    expect(list.json.data[0].kpi_bonus).toBe(500_000);
    ids.mc1 = list.json.data[0].id;
  });

  it('approve → lock; locked period rejects direct edits', async () => {
    expect((await call(accountant, 'POST', `/api/biz/commissions/${ids.mc1}/approve`)).status).toBe(403);
    expect((await call(admin, 'POST', `/api/biz/commissions/${ids.mc1}/approve`)).status).toBe(200);
    const lock = await call(admin, 'POST', '/api/biz/commissions/lock', { period: P });
    expect(lock.status, JSON.stringify(lock.json)).toBe(200);
    // New payment / refund in locked period → 409
    expect((await call(ctv, 'POST', '/api/biz/payments', { transaction_id: ids.tx1, payment_date: '2026-01-20', amount: 5_000_000 })).status).toBe(409);
    expect((await call(accountant, 'POST', '/api/biz/payments', { transaction_id: ids.tx1, kind: 'REFUND', payment_date: '2026-01-25', amount: 5_000_000 })).status).toBe(409);
    // Changing source of a transaction with locked payments → 409
    const upd = await call(admin, 'PUT', `/api/biz/transactions/${ids.tx1}`, { source_id: SRC.ADS, transaction_type: 'NEW', contract_value: 80_000_000 });
    expect(upd.status).toBe(409);
    // Calculating again does not touch the locked row
    const calc = await call(admin, 'POST', '/api/biz/commissions/calculate', { period: P });
    expect(calc.json.data.skipped.some((s: Json) => s.employee_id === ids.ctv && s.status === 'LOCKED')).toBe(true);
  });

  it('payroll: CTV net = commission + KPI, ads budget not added, re-run no duplicates', async () => {
    const alloc = await call(admin, 'POST', '/api/biz/ads/budgets/allocate', { period: P });
    expect(alloc.status, JSON.stringify(alloc.json)).toBe(200);
    expect(alloc.json.data.amount).toBe(5_000_000);
    for (let i = 0; i < 2; i++) {
      const res = await call(admin, 'POST', '/api/payroll/calculate', { year: 2026, month: 1 });
      expect(res.status).toBe(200);
    }
    const rows = await call(admin, 'GET', '/api/payroll?year=2026&month=1&limit=100');
    const mine = rows.json.data.filter((r: Json) => r.employee_id === ids.ctv);
    expect(mine).toHaveLength(1);
    expect(mine[0].sales_commission).toBe(12_000_000);
    expect(mine[0].kpi_bonus).toBe(500_000);
    expect(mine[0].base_salary_paid).toBe(0);
    expect(mine[0].net_salary).toBe(12_500_000);
  });

  it('refund after lock → adjustment in a later reconciliation period', async () => {
    const adj = await call(accountant, 'POST', '/api/biz/adjustments', {
      employee_id: ids.ctv,
      period: '2026-02',
      original_period: P,
      amount: -1_500_000,
      reason: 'Khách hoàn 10.000.000 sau khi chốt kỳ 01/2026',
    });
    expect(adj.status, JSON.stringify(adj.json)).toBe(201);
    expect((await call(accountant, 'POST', `/api/biz/adjustments/${adj.json.data.id}/approve`)).status).toBe(403);
    expect((await call(admin, 'POST', `/api/biz/adjustments/${adj.json.data.id}/approve`)).status).toBe(200);
    await call(admin, 'POST', '/api/payroll/calculate', { year: 2026, month: 2 });
    const rows = await call(admin, 'GET', '/api/payroll?year=2026&month=2&limit=100');
    const mine = rows.json.data.find((r: Json) => r.employee_id === ids.ctv);
    expect(mine.commission_adjustment).toBe(-1_500_000);
  });

  it('pay commission once only', async () => {
    const pay = await call(accountant, 'POST', `/api/biz/commissions/${ids.mc1}/pay`, { paid_date: '2026-02-07', reference: 'UNC-01' });
    expect(pay.status, JSON.stringify(pay.json)).toBe(200);
    expect(pay.json.data.status).toBe('PAID');
    expect((await call(accountant, 'POST', `/api/biz/commissions/${ids.mc1}/pay`, { paid_date: '2026-02-08' })).status).toBe(409);
  });
});

describe('Spec example 2 — multi-source 350M → tier 3', () => {
  const P = '2026-03';
  it('67.500.000 commission + 1.500.000 KPI', async () => {
    await sale(ctv2, SRC.SELF, 150_000_000, '2026-03-05');
    await sale(ctv2, SRC.ADS, 100_000_000, '2026-03-06');
    await sale(ctv2, SRC.DATA, 50_000_000, '2026-03-07');
    await sale(ctv2, SRC.REF, 50_000_000, '2026-03-08');
    await call(admin, 'POST', '/api/biz/commissions/calculate', { period: P });
    const list = await call(admin, 'GET', `/api/biz/commissions?period=${P}&employee_id=${ids.ctv2}`);
    const m = list.json.data[0];
    expect(m.eligible_revenue).toBe(350_000_000);
    expect(m.tier_no).toBe(3);
    expect(m.commission_amount).toBe(67_500_000);
    expect(m.kpi_bonus).toBe(1_500_000);
    const detail = await call(admin, 'GET', `/api/biz/commissions/${m.id}`);
    const by = Object.fromEntries(detail.json.data.details.map((d: Json) => [d.source_code, d.commission_amount]));
    expect(by).toEqual({ SELF: 37_500_000, COMPANY_ADS: 20_000_000, COMPANY_DATA: 5_000_000, REFERRAL: 5_000_000 });
  });
});

describe('Partial payments, pass-through, refunds, cancellation', () => {
  it('one contract paid over two months only counts each month’s share', async () => {
    const s = await sale(ctv2, SRC.SELF, 40_000_000, '2026-04-10', { contract: 100_000_000 });
    const tx = await call(admin, 'GET', `/api/biz/transactions?q=&customer_id=${s.customerId}`);
    expect(tx.json.data[0].status).toBe('PARTIAL');
    const p2 = await call(ctv2, 'POST', '/api/biz/payments', { transaction_id: s.transactionId, payment_date: '2026-05-03', amount: 60_000_000, ads_pass_through: 10_000_000 });
    await call(accountant, 'POST', `/api/biz/payments/${p2.json.data.id}/confirm`);
    const apr = await call(admin, 'GET', `/api/biz/commissions/preview?period=2026-04&employee_id=${ids.ctv2}`);
    const may = await call(admin, 'GET', `/api/biz/commissions/preview?period=2026-05&employee_id=${ids.ctv2}`);
    expect(apr.json.data.eligibleRevenue).toBe(40_000_000);
    expect(may.json.data.eligibleRevenue).toBe(50_000_000); // 60M − 10M ads pass-through
    const tx2 = await call(admin, 'GET', `/api/biz/transactions?customer_id=${s.customerId}`);
    expect(tx2.json.data[0].status).toBe('PAID');

    // Same-day same-amount duplicate is blocked unless forced
    const dup = await call(ctv2, 'POST', '/api/biz/payments', { transaction_id: s.transactionId, payment_date: '2026-05-03', amount: 60_000_000 });
    expect(dup.status).toBe(409);

    // Refund in an open period reduces eligible revenue, cannot exceed collected
    const over = await call(accountant, 'POST', '/api/biz/payments', { transaction_id: s.transactionId, kind: 'REFUND', payment_date: '2026-05-20', amount: 200_000_000 });
    expect(over.status).toBe(400);
    const rf = await call(accountant, 'POST', '/api/biz/payments', { transaction_id: s.transactionId, kind: 'REFUND', payment_date: '2026-05-20', amount: 20_000_000 });
    await call(admin, 'POST', `/api/biz/payments/${rf.json.data.id}/confirm`);
    const may2 = await call(admin, 'GET', `/api/biz/commissions/preview?period=2026-05&employee_id=${ids.ctv2}`);
    expect(may2.json.data.eligibleRevenue).toBe(30_000_000);

    // Approved direct expense is deducted
    const ex = await call(ctv2, 'POST', '/api/biz/expenses', { transaction_id: s.transactionId, expense_date: '2026-05-21', category: 'Chi phí thiết kế', amount: 5_000_000 });
    expect(ex.status, JSON.stringify(ex.json)).toBe(201);
    expect((await call(ctv2, 'POST', `/api/biz/expenses/${ex.json.data.id}/approve`)).status).toBe(403);
    await call(accountant, 'POST', `/api/biz/expenses/${ex.json.data.id}/approve`);
    const may3 = await call(admin, 'GET', `/api/biz/commissions/preview?period=2026-05&employee_id=${ids.ctv2}`);
    expect(may3.json.data.eligibleRevenue).toBe(25_000_000);

    // Cancelled transaction → no commission
    await call(admin, 'POST', `/api/biz/transactions/${s.transactionId}/cancel`);
    const may4 = await call(admin, 'GET', `/api/biz/commissions/preview?period=2026-05&employee_id=${ids.ctv2}`);
    expect(may4.json.data.eligibleRevenue).toBe(0);
    expect(may4.json.data.commissionAmount).toBe(0);
  });

  it('changing source of an open transaction recalculates with the new rate', async () => {
    const s = await sale(ctv2, SRC.SELF, 20_000_000, '2026-06-02');
    let pv = await call(admin, 'GET', `/api/biz/commissions/preview?period=2026-06&employee_id=${ids.ctv2}`);
    expect(pv.json.data.commissionAmount).toBe(3_000_000);
    // Staff cannot change source after approval
    expect((await call(ctv2, 'PUT', `/api/biz/transactions/${s.transactionId}`, { source_id: SRC.REF, transaction_type: 'NEW', contract_value: 20_000_000 })).status).toBe(403);
    expect((await call(admin, 'PUT', `/api/biz/transactions/${s.transactionId}`, { source_id: SRC.REF, transaction_type: 'NEW', contract_value: 20_000_000 })).status).toBe(200);
    pv = await call(admin, 'GET', `/api/biz/commissions/preview?period=2026-06&employee_id=${ids.ctv2}`);
    expect(pv.json.data.commissionAmount).toBe(1_000_000);
  });

  it('renewal is not auto-calculated until the policy defines it', async () => {
    await sale(ctv2, SRC.SELF, 10_000_000, '2026-07-02', { type: 'RENEWAL' });
    const pv = await call(admin, 'GET', `/api/biz/commissions/preview?period=2026-07&employee_id=${ids.ctv2}`);
    expect(pv.json.data.commissionAmount).toBe(0);
    expect(pv.json.data.warnings.join(' ')).toContain('tái ký');
  });
});

describe('Policy versioning — no retroactive change', () => {
  it('rejects effective_from on/before a locked period, applies from the next period only', async () => {
    const cur = await call(admin, 'GET', '/api/biz/policies/current?period=2026-08');
    const base = cur.json.data;
    const body = {
      name: 'CS 2026-08',
      scope: 'GLOBAL',
      effective_from: '2026-01',
      renewal_mode: 'SAME_AS_NEW',
      renewal_percent_bp: 10000,
      ads_deduction_mode: 'NONE',
      ads_deduction_source_code: 'COMPANY_ADS',
      default_ads_budget: 5_000_000,
      reconciliation_day: 3,
      payment_day_from: 5,
      payment_day_to: 10,
      expense_categories: base.expense_categories,
      tiers: base.tiers,
      rates: base.rates.map((r: Json) => (r.source_id === SRC.SELF && r.tier_no === 1 ? { ...r, rate_bp: 1800 } : r)),
      kpi_tiers: base.kpi_tiers,
    };
    expect((await call(accountant, 'POST', '/api/biz/policies', { ...body, effective_from: '2026-08' })).status).toBe(403);
    expect((await call(admin, 'POST', '/api/biz/policies', body)).status).toBe(409);
    const ok = await call(admin, 'POST', '/api/biz/policies', { ...body, effective_from: '2026-08' });
    expect(ok.status, JSON.stringify(ok.json)).toBe(201);
    expect(ok.json.data.version).toBe(2);

    // Locked Jan row is untouched
    const jan = await call(admin, 'GET', `/api/biz/commissions/${ids.mc1}`);
    expect(jan.json.data.commission_amount).toBe(12_000_000);
    expect(jan.json.data.policy_version).toBe(1);

    await sale(ctv2, SRC.SELF, 10_000_000, '2026-08-02');
    const aug = await call(admin, 'GET', `/api/biz/commissions/preview?period=2026-08&employee_id=${ids.ctv2}`);
    expect(aug.json.data.commissionAmount).toBe(1_800_000);
    const jul = await call(admin, 'GET', `/api/biz/commissions/preview?period=2026-07&employee_id=${ids.ctv2}`);
    expect(jul.json.data.policy.version).toBe(1);
  });
});

describe('RBAC & data isolation', () => {
  it('staff only sees own data, cannot open admin dashboard or policy edit', async () => {
    const list = await call(ctv, 'GET', '/api/biz/customers');
    expect(list.json.data.every((c: Json) => c.owner_employee_id === ids.ctv)).toBe(true);
    const other = await call(ctv2, 'GET', '/api/biz/customers');
    const otherId = other.json.data[0].id;
    expect((await call(ctv, 'GET', `/api/biz/customers/${otherId}`)).status).toBe(404);
    expect((await call(ctv, 'GET', '/api/biz/dashboard/admin')).status).toBe(403);
    expect((await call(ctv, 'GET', `/api/biz/commissions/preview?employee_id=${ids.ctv2}`)).status).toBe(403);
    expect((await call(ctv, 'POST', '/api/biz/sources', { code: 'X1', name: 'x' })).status).toBe(403);
    expect((await call(ctv, 'GET', `/api/biz/reports/payroll?period=2026-01`)).status).toBe(403);
    // Staff cannot assign a customer to someone else
    expect((await call(ctv, 'POST', '/api/biz/customers', { name: 'x', source_id: SRC.SELF, owner_employee_id: ids.ctv2 })).status).toBe(403);
  });

  it('me dashboard returns only own figures + ads budget never counted as income', async () => {
    const me = await call(ctv, 'GET', '/api/biz/dashboard/me?period=2026-01');
    expect(me.status, JSON.stringify(me.json)).toBe(200);
    expect(me.json.employee.id).toBe(ids.ctv);
    expect(me.json.ads_budget.allocated).toBe(5_000_000);
    expect(me.json.expected_income.net_income).toBe(12_500_000);
  });

  it('admin dashboard aggregates and never labels remaining as net profit', async () => {
    const d = await call(admin, 'GET', '/api/biz/dashboard/admin?from=2026-01&to=2026-12');
    expect(d.status, JSON.stringify(d.json)).toBe(200);
    expect(d.json.totals.collected).toBeGreaterThan(0);
    expect(d.json.totals).toHaveProperty('remaining_after_commission');
    expect(d.json.totals).not.toHaveProperty('net_profit');
  });

  it('reports respect scope', async () => {
    const r = await call(ctv, 'GET', '/api/biz/reports/revenue?from=2026-01&to=2026-12');
    expect(r.status).toBe(200);
    expect(r.json.data.rows.every((x: Json) => x.owner_name === 'NV CTV01')).toBe(true);
  });
});

describe('Existing payroll unchanged for SALARY employees', () => {
  it('matches PayrollCalculationService exactly', async () => {
    const ts = nowInTimezone();
    for (let d = 1; d <= 24; d++) {
      await d1
        .prepare(`INSERT INTO attendance (id, employee_id, date, status, created_at, updated_at) VALUES (?, ?, ?, 'PRESENT', ?, ?)`)
        .bind(randomId(), ids.sal, `2026-09-${String(d).padStart(2, '0')}`, ts, ts)
        .run();
    }
    await call(admin, 'POST', '/api/revenues', { employee_id: ids.sal, year: 2026, month: 9, amount: 33_333_333 });
    await call(admin, 'POST', '/api/payroll/calculate', { year: 2026, month: 9 });
    const rows = await call(admin, 'GET', '/api/payroll?year=2026&month=9&limit=100');
    const row = rows.json.data.find((r: Json) => r.employee_id === ids.sal);
    const expected = PayrollCalculationService.calculate({
      baseSalary: 10_000_000,
      standardWorkDays: 26,
      presentDays: 24,
      paidLeaveDays: 0,
      unpaidLeaveDays: 0,
      absentDays: 0,
      revenue: 33_333_333,
      commissionRate: 2,
      insuranceBase: 0,
      insuranceRate: 0,
    });
    expect(row.base_salary_paid).toBe(expected.baseSalaryPaid);
    expect(row.commission).toBe(expected.commission);
    expect(row.gross_income).toBe(expected.grossIncome);
    expect(row.net_salary).toBe(expected.netSalary);
    expect(row.sales_commission).toBe(0);
    // staffSalary still sees own payroll via old endpoint
    expect((await call(staffSalary, 'GET', '/api/payroll/my-summary')).status).toBe(200);
  });
});

describe('Website review fixes', () => {
  it('login rate-limit window uses local time (old failures no longer lock the account)', async () => {
    const old = nowInTimezone('Asia/Ho_Chi_Minh', new Date(Date.now() - 20 * 60 * 1000));
    for (let i = 0; i < 10; i++) {
      await d1
        .prepare(`INSERT INTO login_attempts (id, username, ip, success, created_at) VALUES (?, 'rl_user', ?, 0, ?)`)
        .bind(randomId(), COMPANY_IP, old)
        .run();
    }
    const res = await call(null, 'POST', '/api/auth/login', { username: 'rl_user', password: 'wrong-pass' });
    expect(res.status).not.toBe(429);
    const recent = nowInTimezone();
    for (let i = 0; i < 10; i++) {
      await d1
        .prepare(`INSERT INTO login_attempts (id, username, ip, success, created_at) VALUES (?, 'rl_user', ?, 0, ?)`)
        .bind(randomId(), COMPANY_IP, recent)
        .run();
    }
    expect((await call(null, 'POST', '/api/auth/login', { username: 'rl_user', password: 'wrong-pass' })).status).toBe(429);
  });

  it('editing an employee with a duplicate username returns 409 and changes nothing', async () => {
    const a = await createEmployee('DUPA1');
    await createEmployee('DUPB1');
    const res = await call(admin, 'PUT', `/api/employees/${a}`, {
      employee_code: 'DUPA1',
      name: 'Changed name',
      username: 'dupb1',
      base_salary: 0,
      commission_rate: 0,
    });
    expect(res.status).toBe(409);
    const row = await d1.prepare('SELECT name, username FROM employees WHERE id = ?').bind(a).first<Json>();
    expect(row).toMatchObject({ name: 'NV DUPA1', username: 'dupa1' });
  });

  it('payroll lock-period / calculate with an invalid month returns 400, not 500', async () => {
    expect((await call(admin, 'POST', '/api/payroll/lock-period', { year: 2026, month: 13 })).status).toBe(400);
    expect((await call(admin, 'POST', '/api/payroll/calculate', { year: 2026, month: 0 })).status).toBe(400);
  });
});
