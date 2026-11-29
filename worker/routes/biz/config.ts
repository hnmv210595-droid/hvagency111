import { Hono } from 'hono';
import { z } from 'zod';
import { isValidPeriod, LABELS } from '../../../shared/biz';
import { validatePolicy } from '../../../shared/CommissionCalculationService';
import { jsonError } from '../../lib/audit';
import { randomId } from '../../lib/crypto';
import {
  bizAudit,
  currentPeriod,
  now,
  parseJson,
  queryPeriod,
  requireBiz,
  scopeClause,
  type BizApp,
} from '../../lib/biz/context';
import { loadPolicyById, resolvePolicy } from '../../lib/biz/engine';

export const bizConfigRoutes = new Hono<BizApp>();

/** Who am I in the module + what can I do. */
bizConfigRoutes.get('/me', async (c) => {
  const biz = c.get('biz');
  const r = biz.role;
  return c.json({
    data: {
      role: r,
      role_label: LABELS.bizRole[r],
      employee_id: biz.employeeId,
      employee_name: biz.employeeName,
      team_ids: biz.teamIds,
      permissions: {
        manage_policy: r === 'ADMIN',
        manage_sources: r === 'ADMIN',
        confirm_source: r === 'ADMIN' || r === 'LEADER',
        confirm_revenue: r === 'ADMIN' || r === 'ACCOUNTANT',
        calculate_commission: r === 'ADMIN' || r === 'ACCOUNTANT',
        approve_commission: r === 'ADMIN',
        lock_commission: r === 'ADMIN',
        pay_commission: r === 'ADMIN' || r === 'ACCOUNTANT',
        create_adjustment: r === 'ADMIN' || r === 'ACCOUNTANT',
        approve_adjustment: r === 'ADMIN',
        manage_ads_budget: r === 'ADMIN',
        approve_ads_expense: r === 'ADMIN',
        manage_payroll_items: r === 'ADMIN' || r === 'ACCOUNTANT',
        view_admin_dashboard: r !== 'STAFF',
        view_all: r === 'ADMIN' || r === 'ACCOUNTANT',
      },
    },
  });
});

/** Employees visible to the current user (for dropdowns / filters). */
bizConfigRoutes.get('/employees', async (c) => {
  const clauses: string[] = [];
  const binds: unknown[] = [];
  scopeClause(c, 'e.id', clauses, binds);
  if (c.req.query('active') === '1') clauses.push("e.status = 'ACTIVE'");
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const { results } = await c.env.DB.prepare(
    `SELECT e.id, e.employee_code, e.name, e.department, e.position, e.status,
            e.income_type, e.biz_role, e.leader_id, e.allowance, l.name AS leader_name
     FROM employees e LEFT JOIN employees l ON l.id = e.leader_id
     ${where} ORDER BY e.name ASC`,
  )
    .bind(...binds)
    .all();
  return c.json({ data: results ?? [] });
});

/** Admin: set income type / module role / leader / allowance of an employee. */
bizConfigRoutes.put('/employees/:id', requireBiz('ADMIN'), async (c) => {
  const id = (c.req.param('id') ?? '');
  const parsed = await parseJson(
    c,
    z.object({
      income_type: z.enum(['SALARY', 'SALARY_COMMISSION', 'COMMISSION_ONLY', 'CUSTOM']),
      biz_role: z.enum(['STAFF', 'LEADER', 'ACCOUNTANT']),
      leader_id: z.string().nullable().optional(),
      allowance: z.number().int().min(0).max(10_000_000_000),
    }),
  );
  if (!parsed.ok) return parsed.res;
  const body = parsed.data;
  const before = await c.env.DB.prepare(
    'SELECT id, income_type, biz_role, leader_id, allowance FROM employees WHERE id = ?',
  )
    .bind(id)
    .first();
  if (!before) return jsonError('Không tìm thấy nhân sự', 404);
  if (body.leader_id === id) return jsonError('Nhân sự không thể là leader của chính mình', 400);
  if (body.leader_id) {
    const l = await c.env.DB.prepare('SELECT id FROM employees WHERE id = ?').bind(body.leader_id).first();
    if (!l) return jsonError('Leader không tồn tại', 400);
  }
  await c.env.DB.prepare(
    `UPDATE employees SET income_type = ?, biz_role = ?, leader_id = ?, allowance = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(body.income_type, body.biz_role, body.leader_id ?? null, body.allowance, now(), id)
    .run();
  await bizAudit(c, 'UPDATE_EMPLOYEE_POLICY', 'employee', id, { before, after: body });
  const after = await c.env.DB.prepare('SELECT * FROM employees WHERE id = ?').bind(id).first();
  return c.json({ data: after });
});

// --------------------------------------------------------------------------
// Customer sources
// --------------------------------------------------------------------------
bizConfigRoutes.get('/sources', async (c) => {
  const { results } = await c.env.DB.prepare(
    'SELECT * FROM customer_sources ORDER BY sort_order ASC, name ASC',
  ).all();
  return c.json({ data: results ?? [] });
});

const sourceSchema = z.object({
  code: z
    .string()
    .min(2)
    .max(40)
    .regex(/^[A-Z0-9_]+$/, 'Mã chỉ gồm chữ in hoa, số, gạch dưới'),
  name: z.string().min(1).max(120),
  description: z.string().max(500).nullable().optional(),
  is_active: z.boolean().optional(),
  sort_order: z.number().int().min(0).max(1000).optional(),
});

bizConfigRoutes.post('/sources', requireBiz('ADMIN'), async (c) => {
  const parsed = await parseJson(c, sourceSchema);
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;
  const id = randomId();
  const ts = now();
  try {
    await c.env.DB.prepare(
      `INSERT INTO customer_sources (id, code, name, description, is_active, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(id, b.code, b.name, b.description ?? null, b.is_active === false ? 0 : 1, b.sort_order ?? 99, ts, ts)
      .run();
  } catch (e) {
    if (String(e).includes('UNIQUE')) return jsonError('Mã nguồn đã tồn tại', 409);
    throw e;
  }
  await bizAudit(c, 'CREATE_SOURCE', 'customer_source', id, { after: b });
  return c.json({ data: await c.env.DB.prepare('SELECT * FROM customer_sources WHERE id = ?').bind(id).first() }, 201);
});

bizConfigRoutes.put('/sources/:id', requireBiz('ADMIN'), async (c) => {
  const id = (c.req.param('id') ?? '');
  const parsed = await parseJson(c, sourceSchema.omit({ code: true }));
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;
  const before = await c.env.DB.prepare('SELECT * FROM customer_sources WHERE id = ?').bind(id).first();
  if (!before) return jsonError('Không tìm thấy nguồn khách hàng', 404);
  await c.env.DB.prepare(
    `UPDATE customer_sources SET name = ?, description = ?, is_active = ?, sort_order = COALESCE(?, sort_order), updated_at = ? WHERE id = ?`,
  )
    .bind(b.name, b.description ?? null, b.is_active === false ? 0 : 1, b.sort_order ?? null, now(), id)
    .run();
  await bizAudit(c, 'UPDATE_SOURCE', 'customer_source', id, { before, after: b });
  return c.json({ data: await c.env.DB.prepare('SELECT * FROM customer_sources WHERE id = ?').bind(id).first() });
});

// --------------------------------------------------------------------------
// Policies (versioned, immutable)
// --------------------------------------------------------------------------
bizConfigRoutes.get('/policies', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT p.*, e.name AS employee_name, u.username AS created_by_name
     FROM commission_policies p
     LEFT JOIN employees e ON e.id = p.employee_id
     LEFT JOIN users u ON u.id = p.created_by
     ORDER BY p.version DESC`,
  ).all();
  const role = c.get('biz').role;
  // Staff only see global policies + their own personal policy
  const own = c.get('biz').employeeId;
  const rows = (results ?? []).filter(
    (r) => role !== 'STAFF' || r.scope === 'GLOBAL' || r.employee_id === own,
  );
  return c.json({ data: rows });
});

bizConfigRoutes.get('/policies/current', async (c) => {
  const period = queryPeriod(c);
  if (!period) return jsonError('Kỳ không hợp lệ (YYYY-MM)', 400);
  let employeeId = c.req.query('employee_id') || c.get('biz').employeeId;
  const { scopeIds } = c.get('biz');
  if (employeeId && scopeIds !== null && !scopeIds.includes(employeeId)) employeeId = c.get('biz').employeeId;
  const loaded = await resolvePolicy(c.env.DB, period, employeeId);
  return c.json({ data: { ...loaded.row, tiers: loaded.tiers, rates: loaded.rates, kpi_tiers: loaded.kpiTiers, expense_categories: loaded.expenseCategories } });
});

bizConfigRoutes.get('/policies/:id', async (c) => {
  const loaded = await loadPolicyById(c.env.DB, (c.req.param('id') ?? ''));
  if (!loaded) return jsonError('Không tìm thấy chính sách', 404);
  const biz = c.get('biz');
  if (biz.role === 'STAFF' && loaded.row.scope === 'EMPLOYEE' && loaded.row.employee_id !== biz.employeeId) {
    return jsonError('Forbidden', 403);
  }
  return c.json({ data: { ...loaded.row, tiers: loaded.tiers, rates: loaded.rates, kpi_tiers: loaded.kpiTiers, expense_categories: loaded.expenseCategories } });
});

const money = z.number().int().min(0).max(1_000_000_000_000);
const policySchema = z.object({
  name: z.string().min(1).max(200),
  scope: z.enum(['GLOBAL', 'EMPLOYEE']).default('GLOBAL'),
  employee_id: z.string().nullable().optional(),
  effective_from: z.string().refine(isValidPeriod, 'Kỳ áp dụng phải dạng YYYY-MM'),
  renewal_mode: z.enum(['NOT_SET', 'SAME_AS_NEW', 'PERCENT_OF_NEW']),
  renewal_percent_bp: z.number().int().min(0).max(10000).default(10000),
  ads_deduction_mode: z.enum(['NONE', 'DEDUCT_APPROVED']),
  ads_deduction_source_code: z.string().min(1).max(40).default('COMPANY_ADS'),
  default_ads_budget: money,
  reconciliation_day: z.number().int().min(1).max(28),
  payment_day_from: z.number().int().min(1).max(28),
  payment_day_to: z.number().int().min(1).max(28),
  expense_categories: z.array(z.string().min(1).max(100)).max(50),
  note: z.string().max(1000).nullable().optional(),
  tiers: z
    .array(z.object({ tier_no: z.number().int().min(1).max(20), name: z.string().min(1).max(60), min_amount: money }))
    .min(1)
    .max(20),
  rates: z
    .array(z.object({ tier_no: z.number().int().min(1).max(20), source_id: z.string().min(1), rate_bp: z.number().int().min(0).max(10000) }))
    .max(400),
  kpi_tiers: z
    .array(
      z.object({
        level: z.number().int().min(1).max(20),
        name: z.string().min(1).max(60),
        min_amount: money,
        bonus_amount: money,
      }),
    )
    .max(20),
});

bizConfigRoutes.post('/policies', requireBiz('ADMIN'), async (c) => {
  const parsed = await parseJson(c, policySchema);
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;

  if (b.payment_day_from > b.payment_day_to) return jsonError('Ngày thanh toán "từ" phải ≤ "đến"', 400);
  if (b.scope === 'EMPLOYEE') {
    if (!b.employee_id) return jsonError('Chính sách riêng cần chọn nhân sự', 400);
    const emp = await c.env.DB.prepare('SELECT id FROM employees WHERE id = ?').bind(b.employee_id).first();
    if (!emp) return jsonError('Nhân sự không tồn tại', 400);
  }
  const employeeId = b.scope === 'EMPLOYEE' ? b.employee_id! : null;

  const rateMap: Record<number, Record<string, number>> = {};
  for (const r of b.rates) {
    rateMap[r.tier_no] ??= {};
    rateMap[r.tier_no]![r.source_id] = r.rate_bp;
  }
  const errors = validatePolicy({
    tiers: b.tiers.map((t) => ({ tierNo: t.tier_no, name: t.name, minAmount: t.min_amount })),
    rates: rateMap,
    kpiTiers: b.kpi_tiers.map((k) => ({ level: k.level, name: k.name, minAmount: k.min_amount, bonusAmount: k.bonus_amount })),
    renewalMode: b.renewal_mode,
    renewalPercentBp: b.renewal_percent_bp,
  });
  if (errors.length) return jsonError(errors.join('; '), 400, errors);

  const { results: sources } = await c.env.DB.prepare('SELECT id, code FROM customer_sources').all<{ id: string; code: string }>();
  const sourceIds = new Set((sources ?? []).map((s) => s.id));
  if (b.rates.some((r) => !sourceIds.has(r.source_id))) return jsonError('Tỷ lệ tham chiếu nguồn không tồn tại', 400);
  if (!(sources ?? []).some((s) => s.code === b.ads_deduction_source_code)) {
    return jsonError('Nguồn khấu trừ Ads không tồn tại', 400);
  }

  // Không hồi tố: kỳ áp dụng phải sau kỳ đã chốt gần nhất
  const lockedClauses = ["status IN ('LOCKED','PAID')"];
  const lockedBinds: unknown[] = [];
  if (employeeId) {
    lockedClauses.push('employee_id = ?');
    lockedBinds.push(employeeId);
  }
  const lastLocked = await c.env.DB.prepare(
    `SELECT MAX(period) AS p FROM monthly_commissions WHERE ${lockedClauses.join(' AND ')}`,
  )
    .bind(...lockedBinds)
    .first<{ p: string | null }>();
  if (lastLocked?.p && b.effective_from <= lastLocked.p) {
    return jsonError(
      `Không áp dụng hồi tố: kỳ ${lastLocked.p} đã chốt. Chọn kỳ áp dụng từ sau ${lastLocked.p}.`,
      409,
    );
  }

  const ver = await c.env.DB.prepare('SELECT COALESCE(MAX(version), 0) + 1 AS v FROM commission_policies').first<{ v: number }>();
  const version = ver?.v ?? 1;
  const id = randomId();
  const ts = now();
  const db = c.env.DB;
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO commission_policies (
           id, version, scope, employee_id, name, effective_from, renewal_mode, renewal_percent_bp,
           ads_deduction_mode, ads_deduction_source_code, default_ads_budget, reconciliation_day,
           payment_day_from, payment_day_to, expense_categories, note, created_by, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        version,
        b.scope,
        employeeId,
        b.name,
        b.effective_from,
        b.renewal_mode,
        b.renewal_percent_bp,
        b.ads_deduction_mode,
        b.ads_deduction_source_code,
        b.default_ads_budget,
        b.reconciliation_day,
        b.payment_day_from,
        b.payment_day_to,
        JSON.stringify(b.expense_categories),
        b.note ?? null,
        c.get('user').id,
        ts,
      ),
  ];
  for (const t of b.tiers) {
    stmts.push(
      db
        .prepare('INSERT INTO commission_tiers (id, policy_id, tier_no, name, min_amount) VALUES (?, ?, ?, ?, ?)')
        .bind(randomId(), id, t.tier_no, t.name, t.min_amount),
    );
  }
  for (const r of b.rates) {
    stmts.push(
      db
        .prepare('INSERT INTO commission_rates (id, policy_id, tier_no, source_id, rate_bp) VALUES (?, ?, ?, ?, ?)')
        .bind(randomId(), id, r.tier_no, r.source_id, r.rate_bp),
    );
  }
  for (const k of b.kpi_tiers) {
    stmts.push(
      db
        .prepare('INSERT INTO kpi_tiers (id, policy_id, level, name, min_amount, bonus_amount) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(randomId(), id, k.level, k.name, k.min_amount, k.bonus_amount),
    );
  }
  try {
    await db.batch(stmts);
  } catch (e) {
    if (String(e).includes('UNIQUE')) return jsonError('Dữ liệu bậc/tỷ lệ bị trùng hoặc phiên bản đã tồn tại, thử lại', 409);
    throw e;
  }

  // Previous version for history diff
  const prev = await resolvePolicy(db, b.effective_from > currentPeriod() ? b.effective_from : currentPeriod(), employeeId).catch(() => null);
  await bizAudit(c, 'CREATE_POLICY', 'commission_policy', id, {
    version,
    effective_from: b.effective_from,
    scope: b.scope,
    employee_id: employeeId,
    after: b,
    current_effective_policy: prev?.row.id ?? null,
  });

  const loaded = await loadPolicyById(db, id);
  return c.json({ data: { ...loaded!.row, tiers: loaded!.tiers, rates: loaded!.rates, kpi_tiers: loaded!.kpiTiers } }, 201);
});
