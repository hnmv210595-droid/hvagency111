import { Hono } from 'hono';
import { isValidPeriod, LABELS, previousPeriod } from '../../../shared/biz';
import { jsonError } from '../../lib/audit';
import {
  canSeeEmployee,
  currentPeriod,
  queryPeriod,
  requireBiz,
  scopeClause,
  type BizApp,
  type BizCtx,
} from '../../lib/biz/context';
import { computeCommission, resolvePolicy } from '../../lib/biz/engine';
import { estimateIncome } from '../payroll';

export const bizDashboardRoutes = new Hono<BizApp>();

function rangeOf(c: BizCtx) {
  const cur = currentPeriod();
  const from = c.req.query('from');
  const to = c.req.query('to');
  return {
    from: from && isValidPeriod(from) ? from : cur,
    to: to && isValidPeriod(to) ? to : cur,
  };
}

/** WHERE for payment-based metrics (shared filters). */
function paymentFilters(c: BizCtx, from: string, to: string) {
  const clauses = ["p.status = 'CONFIRMED'", "t.status != 'CANCELLED'", 'p.period >= ?', 'p.period <= ?'];
  const binds: unknown[] = [from, to];
  scopeClause(c, 't.owner_employee_id', clauses, binds);
  for (const [param, col] of [
    ['employee_id', 't.owner_employee_id'],
    ['department', 'e.department'],
    ['source_id', 't.source_id'],
    ['platform', 't.platform'],
    ['tx_status', 't.status'],
  ] as const) {
    const v = c.req.query(param);
    if (v) {
      clauses.push(`${col} = ?`);
      binds.push(v);
    }
  }
  return { where: `WHERE ${clauses.join(' AND ')}`, binds };
}

const NET = `CASE WHEN p.kind = 'PAYMENT' THEN p.amount - p.ads_pass_through ELSE -p.amount END`;
const PAY_FROM = `FROM transaction_payments p
  JOIN customer_transactions t ON t.id = p.transaction_id
  JOIN customer_sources s ON s.id = t.source_id
  LEFT JOIN employees e ON e.id = t.owner_employee_id`;

bizDashboardRoutes.get('/dashboard/admin', requireBiz('ADMIN', 'ACCOUNTANT', 'LEADER'), async (c) => {
  const db = c.env.DB;
  const { from, to } = rangeOf(c);
  if (from > to) return jsonError('Khoảng thời gian không hợp lệ', 400);
  const pf = paymentFilters(c, from, to);
  const gran = c.req.query('granularity') ?? 'month';
  const bucket =
    gran === 'day'
      ? 'p.payment_date'
      : gran === 'quarter'
        ? "substr(p.period,1,4) || '-Q' || ((CAST(substr(p.period,6,2) AS INTEGER) + 2) / 3)"
        : gran === 'year'
          ? 'substr(p.period,1,4)'
          : 'p.period';

  // Expense filters mirror payment filters
  const xClauses = ["x.status = 'APPROVED'", "t.status != 'CANCELLED'", 'x.period >= ?', 'x.period <= ?'];
  const xBinds: unknown[] = [from, to];
  scopeClause(c, 't.owner_employee_id', xClauses, xBinds);
  for (const [param, col] of [
    ['employee_id', 't.owner_employee_id'],
    ['department', 'e.department'],
    ['source_id', 't.source_id'],
    ['platform', 't.platform'],
    ['tx_status', 't.status'],
  ] as const) {
    const v = c.req.query(param);
    if (v) {
      xClauses.push(`${col} = ?`);
      xBinds.push(v);
    }
  }

  const mClauses = ['m.period >= ?', 'm.period <= ?', "m.status != 'CANCELLED'"];
  const mBinds: unknown[] = [from, to];
  scopeClause(c, 'm.employee_id', mClauses, mBinds);
  for (const [param, col] of [
    ['employee_id', 'm.employee_id'],
    ['department', 'e.department'],
  ] as const) {
    const v = c.req.query(param);
    if (v) {
      mClauses.push(`${col} = ?`);
      mBinds.push(v);
    }
  }
  const aClauses = ['b.period >= ?', 'b.period <= ?'];
  const aBinds: unknown[] = [from, to];
  scopeClause(c, 'b.employee_id', aClauses, aBinds);
  const empFilter = c.req.query('employee_id');
  if (empFilter) {
    aClauses.push('b.employee_id = ?');
    aBinds.push(empFilter);
  }
  const custClauses: string[] = [];
  const custBinds: unknown[] = [];
  scopeClause(c, 'owner_employee_id', custClauses, custBinds);

  const [totals, expenses, bySource, byPlatform, ranking, chart, commission, commissionChart, ads, ctv, customers] =
    await db.batch([
      db
        .prepare(
          `SELECT COALESCE(SUM(CASE WHEN p.kind='PAYMENT' THEN p.amount ELSE 0 END),0) AS collected,
                  COALESCE(SUM(CASE WHEN p.kind='PAYMENT' THEN p.ads_pass_through ELSE 0 END),0) AS ads_pass_through,
                  COALESCE(SUM(CASE WHEN p.kind='REFUND' THEN p.amount ELSE 0 END),0) AS refunds
           ${PAY_FROM} ${pf.where}`,
        )
        .bind(...pf.binds),
      db
        .prepare(
          `SELECT COALESCE(SUM(x.amount),0) AS expenses FROM transaction_expenses x
           JOIN customer_transactions t ON t.id = x.transaction_id LEFT JOIN employees e ON e.id = t.owner_employee_id
           WHERE ${xClauses.join(' AND ')}`,
        )
        .bind(...xBinds),
      db
        .prepare(`SELECT s.id, s.code, s.name, COALESCE(SUM(${NET}),0) AS revenue ${PAY_FROM} ${pf.where} GROUP BY s.id ORDER BY revenue DESC`)
        .bind(...pf.binds),
      db
        .prepare(`SELECT COALESCE(t.platform,'OTHER') AS platform, COALESCE(SUM(${NET}),0) AS revenue ${PAY_FROM} ${pf.where} GROUP BY COALESCE(t.platform,'OTHER') ORDER BY revenue DESC`)
        .bind(...pf.binds),
      db
        .prepare(
          `SELECT e.id, e.name, e.employee_code, e.department, e.income_type, COALESCE(SUM(${NET}),0) AS revenue, COUNT(DISTINCT t.id) AS deals
           ${PAY_FROM} ${pf.where} AND e.id IS NOT NULL GROUP BY e.id ORDER BY revenue DESC LIMIT 20`,
        )
        .bind(...pf.binds),
      db
        .prepare(
          `SELECT ${bucket} AS label,
                  COALESCE(SUM(CASE WHEN p.kind='PAYMENT' THEN p.amount ELSE 0 END),0) AS collected,
                  COALESCE(SUM(${NET}),0) AS net
           ${PAY_FROM} ${pf.where} GROUP BY label ORDER BY label`,
        )
        .bind(...pf.binds),
      db
        .prepare(
          `SELECT COALESCE(SUM(m.commission_amount),0) AS commission, COALESCE(SUM(m.kpi_bonus),0) AS kpi,
                  COALESCE(SUM(m.eligible_revenue),0) AS eligible,
                  COALESCE(SUM(CASE WHEN m.status IN ('APPROVED','LOCKED','PAID') THEN m.commission_amount + m.kpi_bonus ELSE 0 END),0) AS approved,
                  COALESCE(SUM(CASE WHEN m.status = 'PAID' THEN m.commission_amount + m.kpi_bonus ELSE 0 END),0) AS paid
           FROM monthly_commissions m JOIN employees e ON e.id = m.employee_id WHERE ${mClauses.join(' AND ')}`,
        )
        .bind(...mBinds),
      db
        .prepare(
          `SELECT m.period AS label, COALESCE(SUM(m.commission_amount),0) AS commission, COALESCE(SUM(m.kpi_bonus),0) AS kpi
           FROM monthly_commissions m JOIN employees e ON e.id = m.employee_id WHERE ${mClauses.join(' AND ')}
           GROUP BY m.period ORDER BY m.period`,
        )
        .bind(...mBinds),
      db
        .prepare(
          `SELECT COALESCE(SUM(CASE WHEN b.status != 'REVOKED' THEN b.allocated_amount ELSE 0 END),0) AS allocated,
                  COALESCE(SUM((SELECT COALESCE(SUM(a.amount),0) FROM ads_expenses a WHERE a.budget_id = b.id AND a.status = 'APPROVED')),0) AS used,
                  COALESCE(SUM(b.leads_count),0) AS leads, COALESCE(SUM(b.closed_count),0) AS closed
           FROM ads_budgets b WHERE ${aClauses.join(' AND ')}`,
        )
        .bind(...aBinds),
      db.prepare(
        `SELECT COUNT(*) AS cnt FROM employees WHERE status = 'ACTIVE' AND income_type = 'COMMISSION_ONLY'`,
      ),
      db
        .prepare(`SELECT COUNT(*) AS cnt FROM customers ${custClauses.length ? `WHERE ${custClauses.join(' AND ')}` : ''}`)
        .bind(...custBinds),
    ]);

  const t = (totals!.results?.[0] ?? {}) as { collected: number; ads_pass_through: number; refunds: number };
  const ex = Number((expenses!.results?.[0] as { expenses: number })?.expenses ?? 0);
  const cm = (commission!.results?.[0] ?? {}) as { commission: number; kpi: number; approved: number; paid: number; eligible: number };
  const ad = (ads!.results?.[0] ?? {}) as { allocated: number; used: number; leads: number; closed: number };
  const eligible = (t.collected ?? 0) - (t.ads_pass_through ?? 0) - (t.refunds ?? 0) - ex;
  const adsRevenue = ((bySource!.results ?? []) as Array<{ code: string; revenue: number }>)
    .filter((r) => r.code === 'COMPANY_ADS')
    .reduce((s, r) => s + r.revenue, 0);

  return c.json({
    range: { from, to, granularity: gran },
    totals: {
      collected: t.collected ?? 0,
      ads_pass_through: t.ads_pass_through ?? 0,
      refunds: t.refunds ?? 0,
      expenses: ex,
      total_costs: ex + (t.refunds ?? 0) + (t.ads_pass_through ?? 0),
      eligible_revenue: eligible,
      commission: cm.commission ?? 0,
      kpi_bonus: cm.kpi ?? 0,
      commission_approved: cm.approved ?? 0,
      commission_paid: cm.paid ?? 0,
      ads_allocated: ad.allocated ?? 0,
      ads_used: ad.used ?? 0,
      ads_leads: ad.leads ?? 0,
      ads_closed: ad.closed ?? 0,
      ads_revenue: adsRevenue,
      ads_efficiency: ad.used ? Math.round((adsRevenue / ad.used) * 100) / 100 : null,
      ctv_count: (ctv!.results?.[0] as { cnt: number })?.cnt ?? 0,
      customer_count: (customers!.results?.[0] as { cnt: number })?.cnt ?? 0,
      /** KHÔNG phải lợi nhuận ròng — chưa trừ chi phí vận hành, thuế, nghĩa vụ khác. */
      remaining_after_commission: eligible - (cm.commission ?? 0) - (cm.kpi ?? 0) - (ad.used ?? 0),
    },
    by_source: bySource!.results ?? [],
    by_platform: ((byPlatform!.results ?? []) as Array<{ platform: string; revenue: number }>).map((r) => ({
      ...r,
      label: LABELS.platform[r.platform as keyof typeof LABELS.platform] ?? r.platform,
    })),
    ranking: ranking!.results ?? [],
    revenue_chart: chart!.results ?? [],
    commission_chart: commissionChart!.results ?? [],
  });
});

/** Dashboard nhân viên / CTV — chỉ dữ liệu của chính mình. */
bizDashboardRoutes.get('/dashboard/me', async (c) => {
  const db = c.env.DB;
  const period = queryPeriod(c);
  if (!period) return jsonError('Kỳ không hợp lệ', 400);
  let employeeId = c.get('biz').employeeId;
  const asEmp = c.req.query('employee_id');
  if (asEmp && canSeeEmployee(c, asEmp)) employeeId = asEmp;
  if (!employeeId) return jsonError('Tài khoản chưa gắn hồ sơ nhân sự', 404);

  const emp = await db
    .prepare('SELECT id, name, employee_code, income_type, allowance, base_salary FROM employees WHERE id = ?')
    .bind(employeeId)
    .first<{ id: string; name: string; employee_code: string; income_type: string; allowance: number; base_salary: number }>();
  if (!emp) return jsonError('Không tìm thấy nhân sự', 404);

  const [computed, policy, stored, budget, customers, history, payments] = await Promise.all([
    computeCommission(db, employeeId, period),
    resolvePolicy(db, period, employeeId),
    db.prepare('SELECT * FROM monthly_commissions WHERE employee_id = ? AND period = ?').bind(employeeId, period).first<{
      status: string;
      commission_amount: number;
      kpi_bonus: number;
    }>(),
    db
      .prepare(
        `SELECT b.*, COALESCE((SELECT SUM(a.amount) FROM ads_expenses a WHERE a.budget_id = b.id AND a.status = 'APPROVED'),0) AS used_amount
         FROM ads_budgets b WHERE b.employee_id = ? AND b.period = ?`,
      )
      .bind(employeeId, period)
      .first<{ allocated_amount: number; used_amount: number; status: string }>(),
    db
      .prepare(
        `SELECT cu.id, cu.customer_code, cu.name, cu.status, cu.platform, s.name AS source_name, cu.received_date
         FROM customers cu JOIN customer_sources s ON s.id = cu.source_id
         WHERE cu.owner_employee_id = ? ORDER BY cu.updated_at DESC LIMIT 20`,
      )
      .bind(employeeId)
      .all(),
    db
      .prepare(
        `SELECT m.period, m.eligible_revenue, m.tier_name, m.commission_amount, m.kpi_bonus, m.status, cp.paid_date
         FROM monthly_commissions m LEFT JOIN commission_payments cp ON cp.monthly_commission_id = m.id
         WHERE m.employee_id = ? ORDER BY m.period DESC LIMIT 12`,
      )
      .bind(employeeId)
      .all(),
    db
      .prepare(`SELECT * FROM commission_payments WHERE employee_id = ? ORDER BY paid_date DESC LIMIT 24`)
      .bind(employeeId)
      .all(),
  ]);

  const { results: sources } = await db
    .prepare('SELECT id, code, name FROM customer_sources WHERE is_active = 1 ORDER BY sort_order')
    .all<{ id: string; code: string; name: string }>();

  const r = computed.result;
  const approvedStatuses = ['APPROVED', 'LOCKED', 'PAID'];
  const approved = stored && approvedStatuses.includes(stored.status) ? stored.commission_amount + stored.kpi_bonus : 0;
  const income = await estimateIncome(db, employeeId, period, {
    salesCommission: r.commissionAmount,
    kpiBonus: r.kpiBonus,
  });

  const allocated = budget && budget.status !== 'REVOKED' ? budget.allocated_amount : 0;
  return c.json({
    period,
    employee: emp,
    is_estimate: !stored || !['LOCKED', 'PAID'].includes(stored.status),
    commission_status: stored?.status ?? null,
    eligible_revenue: r.eligibleRevenue,
    tier: { no: r.tierNo, name: r.tierName },
    next_tier: r.nextTier,
    kpi: { level: r.kpiLevel, name: r.kpiName, bonus: r.kpiBonus },
    next_kpi: r.nextKpi,
    commission_estimate: r.commissionAmount,
    commission_approved: approved,
    details: r.details,
    warnings: r.warnings,
    policy: {
      id: policy.row.id,
      version: policy.row.version,
      name: policy.row.name,
      tiers: policy.tiers,
      kpi_tiers: policy.kpiTiers,
      rates: (sources ?? []).map((s) => ({
        source_id: s.id,
        source_code: s.code,
        source_name: s.name,
        by_tier: policy.tiers.map((t) => ({
          tier_no: t.tier_no,
          rate_bp: policy.def.rates[t.tier_no]?.[s.id] ?? 0,
        })),
        current_rate_bp: policy.def.rates[r.tierNo]?.[s.id] ?? 0,
      })),
      payment_day_from: policy.row.payment_day_from,
      payment_day_to: policy.row.payment_day_to,
    },
    ads_budget: {
      allocated,
      used: budget?.used_amount ?? 0,
      remaining: Math.max(0, allocated - (budget?.used_amount ?? 0)),
      status: budget?.status ?? null,
      note: 'Ngân sách Ads là ngân sách hỗ trợ tìm khách, không phải thu nhập và không cộng vào lương.',
    },
    expected_income: income,
    customers: customers.results ?? [],
    history: history.results ?? [],
    payments: payments.results ?? [],
    previous_period: previousPeriod(period),
  });
});
