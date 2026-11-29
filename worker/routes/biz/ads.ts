import { Hono } from 'hono';
import { z } from 'zod';
import { isValidPeriod, periodOf, PLATFORMS } from '../../../shared/biz';
import { jsonError } from '../../lib/audit';
import { randomId } from '../../lib/crypto';
import {
  bizAudit,
  canSeeEmployee,
  markCommissionStale,
  now,
  parseJson,
  queryPeriod,
  requireBiz,
  scopeClause,
  type BizApp,
} from '../../lib/biz/context';
import { resolvePolicy } from '../../lib/biz/engine';

export const bizAdsRoutes = new Hono<BizApp>();

/** Budgets with usage + efficiency metrics. Ads budget is NEVER income. */
bizAdsRoutes.get('/ads/budgets', async (c) => {
  const period = queryPeriod(c);
  if (!period) return jsonError('Kỳ không hợp lệ', 400);
  const clauses = ['b.period = ?'];
  const binds: unknown[] = [period];
  scopeClause(c, 'b.employee_id', clauses, binds);
  const emp = c.req.query('employee_id');
  if (emp) {
    clauses.push('b.employee_id = ?');
    binds.push(emp);
  }
  const { results } = await c.env.DB.prepare(
    `SELECT b.*, e.name AS employee_name, e.employee_code, e.department,
       COALESCE((SELECT SUM(a.amount) FROM ads_expenses a WHERE a.budget_id = b.id AND a.status = 'APPROVED'), 0) AS used_amount,
       COALESCE((SELECT SUM(a.amount) FROM ads_expenses a WHERE a.budget_id = b.id AND a.status = 'PENDING'), 0) AS pending_amount,
       COALESCE((
         SELECT SUM(CASE WHEN p.kind = 'PAYMENT' THEN p.amount - p.ads_pass_through ELSE -p.amount END)
         FROM transaction_payments p
         JOIN customer_transactions t ON t.id = p.transaction_id
         JOIN customer_sources s ON s.id = t.source_id
         WHERE t.owner_employee_id = b.employee_id AND p.period = b.period AND p.status = 'CONFIRMED'
           AND s.code = 'COMPANY_ADS' AND t.status != 'CANCELLED'
       ), 0) AS ads_revenue
     FROM ads_budgets b JOIN employees e ON e.id = b.employee_id
     WHERE ${clauses.join(' AND ')} ORDER BY e.name ASC`,
  )
    .bind(...binds)
    .all<Record<string, number | string | null>>();
  const data = (results ?? []).map((r) => {
    const allocated = Number(r.allocated_amount);
    const used = Number(r.used_amount);
    const leads = Number(r.leads_count);
    const closed = Number(r.closed_count);
    const revenue = Number(r.ads_revenue);
    return {
      ...r,
      remaining_amount: r.status === 'REVOKED' ? 0 : Math.max(0, allocated - used),
      cost_per_lead: leads > 0 ? Math.round(used / leads) : null,
      cost_per_customer: closed > 0 ? Math.round(used / closed) : null,
      /** Doanh thu Ads / chi phí Ads đã dùng (lần) */
      efficiency: used > 0 ? Math.round((revenue / used) * 100) / 100 : null,
      usage_percent: allocated > 0 ? Math.round((used / allocated) * 1000) / 10 : null,
    };
  });
  return c.json({ data, period });
});

/** Cấp ngân sách tháng cho nhiều CTV (mặc định: tất cả CTV đang hoạt động). Không ghi đè budget đã có. */
bizAdsRoutes.post('/ads/budgets/allocate', requireBiz('ADMIN'), async (c) => {
  const parsed = await parseJson(
    c,
    z.object({
      period: z.string().refine(isValidPeriod, 'Kỳ phải dạng YYYY-MM'),
      employee_ids: z.array(z.string()).optional(),
      amount: z.number().int().min(0).max(1_000_000_000_000).optional(),
    }),
  );
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;
  const db = c.env.DB;
  let ids = b.employee_ids;
  if (!ids?.length) {
    const { results } = await db
      .prepare(`SELECT id FROM employees WHERE status = 'ACTIVE' AND income_type = 'COMMISSION_ONLY'`)
      .all<{ id: string }>();
    ids = (results ?? []).map((r) => r.id);
  }
  if (!ids.length) return jsonError('Chưa có CTV nào (hình thức thu nhập "CTV") để cấp ngân sách', 400);
  const policy = await resolvePolicy(db, b.period);
  const amount = b.amount ?? policy.row.default_ads_budget;
  const ts = now();
  const stmts = ids.map((eid) =>
    db
      .prepare(
        `INSERT INTO ads_budgets (id, employee_id, period, allocated_amount, status, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, ?) ON CONFLICT(employee_id, period) DO NOTHING`,
      )
      .bind(randomId(), eid, b.period, amount, c.get('user').id, ts, ts),
  );
  const res = await db.batch(stmts);
  const created = res.reduce((s, r) => s + (r.meta.changes ?? 0), 0);
  await bizAudit(c, 'ALLOCATE_ADS_BUDGET', 'ads_budget_period', b.period, { amount, employees: ids.length, created });
  return c.json({ data: { created, skipped: ids.length - created, amount } });
});

bizAdsRoutes.put('/ads/budgets/:id', async (c) => {
  const id = (c.req.param('id') ?? '');
  const db = c.env.DB;
  const before = await db.prepare('SELECT * FROM ads_budgets WHERE id = ?').bind(id).first<{
    employee_id: string;
    allocated_amount: number;
    status: string;
  }>();
  if (!before || !canSeeEmployee(c, before.employee_id)) return jsonError('Không tìm thấy ngân sách', 404);
  const parsed = await parseJson(
    c,
    z.object({
      allocated_amount: z.number().int().min(0).max(1_000_000_000_000).optional(),
      status: z.enum(['ACTIVE', 'PAUSED', 'REVOKED']).optional(),
      leads_count: z.number().int().min(0).max(10_000_000).optional(),
      potential_count: z.number().int().min(0).max(10_000_000).optional(),
      closed_count: z.number().int().min(0).max(10_000_000).optional(),
      note: z.string().max(1000).nullable().optional(),
    }),
  );
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;
  const isAdmin = c.get('biz').role === 'ADMIN';
  if (!isAdmin && (b.allocated_amount != null || b.status != null)) {
    return jsonError('Chỉ Admin được điều chỉnh, tạm dừng hoặc thu hồi ngân sách', 403);
  }
  if (b.allocated_amount != null) {
    const used = await db
      .prepare(`SELECT COALESCE(SUM(amount),0) AS used FROM ads_expenses WHERE budget_id = ? AND status = 'APPROVED'`)
      .bind(id)
      .first<{ used: number }>();
    if (b.allocated_amount < (used?.used ?? 0)) return jsonError('Ngân sách mới thấp hơn số đã sử dụng', 400);
  }
  await db
    .prepare(
      `UPDATE ads_budgets SET
         allocated_amount = COALESCE(?, allocated_amount), status = COALESCE(?, status),
         leads_count = COALESCE(?, leads_count), potential_count = COALESCE(?, potential_count),
         closed_count = COALESCE(?, closed_count), note = COALESCE(?, note), updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      b.allocated_amount ?? null,
      b.status ?? null,
      b.leads_count ?? null,
      b.potential_count ?? null,
      b.closed_count ?? null,
      b.note ?? null,
      now(),
      id,
    )
    .run();
  await bizAudit(c, 'UPDATE_ADS_BUDGET', 'ads_budget', id, { before, after: b });
  return c.json({ data: await db.prepare('SELECT * FROM ads_budgets WHERE id = ?').bind(id).first() });
});

bizAdsRoutes.get('/ads/expenses', async (c) => {
  const clauses: string[] = [];
  const binds: unknown[] = [];
  scopeClause(c, 'a.employee_id', clauses, binds);
  for (const [param, col] of [
    ['period', 'b.period'],
    ['status', 'a.status'],
    ['budget_id', 'a.budget_id'],
    ['employee_id', 'a.employee_id'],
  ] as const) {
    const v = c.req.query(param);
    if (v) {
      clauses.push(`${col} = ?`);
      binds.push(v);
    }
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const { results } = await c.env.DB.prepare(
    `SELECT a.*, b.period, e.name AS employee_name, u.username AS approved_by_name
     FROM ads_expenses a JOIN ads_budgets b ON b.id = a.budget_id JOIN employees e ON e.id = a.employee_id
     LEFT JOIN users u ON u.id = a.approved_by
     ${where} ORDER BY a.spend_date DESC, a.created_at DESC LIMIT 1000`,
  )
    .bind(...binds)
    .all();
  return c.json({ data: results ?? [] });
});

bizAdsRoutes.post('/ads/expenses', async (c) => {
  const parsed = await parseJson(
    c,
    z.object({
      budget_id: z.string().min(1),
      spend_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      platform: z.enum(PLATFORMS as [string, ...string[]]).nullable().optional(),
      amount: z.number().int().min(1).max(1_000_000_000_000),
      note: z.string().max(1000).nullable().optional(),
      attachment_url: z.string().url().max(1000).nullable().optional().or(z.literal('')),
    }),
  );
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;
  const db = c.env.DB;
  const budget = await db.prepare('SELECT * FROM ads_budgets WHERE id = ?').bind(b.budget_id).first<{
    id: string;
    employee_id: string;
    period: string;
    status: string;
  }>();
  if (!budget || !canSeeEmployee(c, budget.employee_id)) return jsonError('Không tìm thấy ngân sách', 404);
  if (budget.status !== 'ACTIVE') return jsonError('Ngân sách đang tạm dừng hoặc đã thu hồi', 409);
  if (periodOf(b.spend_date) !== budget.period) return jsonError(`Ngày chi phải thuộc kỳ ${budget.period}`, 400);
  const id = randomId();
  const ts = now();
  await db
    .prepare(
      `INSERT INTO ads_expenses (id, budget_id, employee_id, spend_date, platform, amount, status, note, attachment_url, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?)`,
    )
    .bind(id, budget.id, budget.employee_id, b.spend_date, b.platform ?? null, b.amount, b.note ?? null, b.attachment_url || null, c.get('user').id, ts, ts)
    .run();
  await bizAudit(c, 'CREATE_ADS_EXPENSE', 'ads_expense', id, { after: b });
  return c.json({ data: await db.prepare('SELECT * FROM ads_expenses WHERE id = ?').bind(id).first() }, 201);
});

bizAdsRoutes.post('/ads/expenses/:id/:action{approve|reject}', requireBiz('ADMIN'), async (c) => {
  const id = (c.req.param('id') ?? '');
  const action = (c.req.param('action') ?? '');
  const db = c.env.DB;
  const a = await db.prepare('SELECT * FROM ads_expenses WHERE id = ?').bind(id).first<{
    budget_id: string;
    amount: number;
    status: string;
    deducted_in_commission_id: string | null;
  }>();
  if (!a) return jsonError('Không tìm thấy khoản chi', 404);
  if (a.status !== 'PENDING') return jsonError('Khoản chi đã được xử lý', 409);
  if (action === 'approve') {
    const b = await db
      .prepare(
        `SELECT b.allocated_amount, b.status,
           COALESCE((SELECT SUM(amount) FROM ads_expenses WHERE budget_id = b.id AND status = 'APPROVED'), 0) AS used
         FROM ads_budgets b WHERE b.id = ?`,
      )
      .bind(a.budget_id)
      .first<{ allocated_amount: number; status: string; used: number }>();
    if (!b || b.status !== 'ACTIVE') return jsonError('Ngân sách không còn hiệu lực', 409);
    if (b.used + a.amount > b.allocated_amount) {
      return jsonError(`Vượt ngân sách còn lại (${b.allocated_amount - b.used} VNĐ)`, 409);
    }
  }
  const status = action === 'approve' ? 'APPROVED' : 'REJECTED';
  const ts = now();
  await db
    .prepare('UPDATE ads_expenses SET status = ?, approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?')
    .bind(status, c.get('user').id, ts, ts, id)
    .run();
  const bud = await db.prepare('SELECT employee_id, period FROM ads_budgets WHERE id = ?').bind(a.budget_id).first<{ employee_id: string; period: string }>();
  if (bud) await markCommissionStale(db, bud.employee_id, bud.period);
  await bizAudit(c, action === 'approve' ? 'APPROVE_ADS_EXPENSE' : 'REJECT_ADS_EXPENSE', 'ads_expense', id, {
    before: { status: a.status },
    after: { status },
  });
  return c.json({ data: await db.prepare('SELECT * FROM ads_expenses WHERE id = ?').bind(id).first() });
});
