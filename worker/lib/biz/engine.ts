import {
  calculateMonthlyCommission,
  type CommissionResult,
  type PolicyDef,
  type RevenueGroup,
} from '../../../shared/CommissionCalculationService';
import { randomId } from '../crypto';
import { nowInTimezone } from '../time';

export interface PolicyRow {
  id: string;
  version: number;
  scope: 'GLOBAL' | 'EMPLOYEE';
  employee_id: string | null;
  name: string;
  effective_from: string;
  renewal_mode: 'NOT_SET' | 'SAME_AS_NEW' | 'PERCENT_OF_NEW';
  renewal_percent_bp: number;
  ads_deduction_mode: 'NONE' | 'DEDUCT_APPROVED';
  ads_deduction_source_code: string;
  default_ads_budget: number;
  reconciliation_day: number;
  payment_day_from: number;
  payment_day_to: number;
  expense_categories: string;
  note: string | null;
  created_by: string | null;
  created_at: string;
}

export interface LoadedPolicy {
  row: PolicyRow;
  def: PolicyDef;
  tiers: Array<{ tier_no: number; name: string; min_amount: number }>;
  rates: Array<{ tier_no: number; source_id: string; rate_bp: number }>;
  kpiTiers: Array<{ level: number; name: string; min_amount: number; bonus_amount: number }>;
  expenseCategories: string[];
}

export async function loadPolicyById(db: D1Database, id: string): Promise<LoadedPolicy | null> {
  const row = await db.prepare('SELECT * FROM commission_policies WHERE id = ?').bind(id).first<PolicyRow>();
  if (!row) return null;
  const [tiers, rates, kpi] = await db.batch([
    db.prepare('SELECT tier_no, name, min_amount FROM commission_tiers WHERE policy_id = ? ORDER BY min_amount').bind(id),
    db.prepare('SELECT tier_no, source_id, rate_bp FROM commission_rates WHERE policy_id = ?').bind(id),
    db.prepare('SELECT level, name, min_amount, bonus_amount FROM kpi_tiers WHERE policy_id = ? ORDER BY min_amount').bind(id),
  ]);
  const tierRows = (tiers!.results ?? []) as LoadedPolicy['tiers'];
  const rateRows = (rates!.results ?? []) as LoadedPolicy['rates'];
  const kpiRows = (kpi!.results ?? []) as LoadedPolicy['kpiTiers'];

  const rateMap: PolicyDef['rates'] = {};
  for (const r of rateRows) {
    rateMap[r.tier_no] ??= {};
    rateMap[r.tier_no]![r.source_id] = r.rate_bp;
  }
  let expenseCategories: string[] = [];
  try {
    const parsed = JSON.parse(row.expense_categories) as unknown;
    if (Array.isArray(parsed)) expenseCategories = parsed.filter((x): x is string => typeof x === 'string');
  } catch {
    expenseCategories = [];
  }

  return {
    row,
    tiers: tierRows,
    rates: rateRows,
    kpiTiers: kpiRows,
    expenseCategories,
    def: {
      tiers: tierRows.map((t) => ({ tierNo: t.tier_no, name: t.name, minAmount: t.min_amount })),
      rates: rateMap,
      kpiTiers: kpiRows.map((k) => ({
        level: k.level,
        name: k.name,
        minAmount: k.min_amount,
        bonusAmount: k.bonus_amount,
      })),
      renewalMode: row.renewal_mode,
      renewalPercentBp: row.renewal_percent_bp,
    },
  };
}

/** Policy effective for (period, employee): employee-specific first, then global; latest version wins. */
export async function resolvePolicy(
  db: D1Database,
  period: string,
  employeeId?: string | null,
): Promise<LoadedPolicy> {
  const row = await db
    .prepare(
      `SELECT id FROM commission_policies
       WHERE effective_from <= ?
         AND (scope = 'GLOBAL' OR (scope = 'EMPLOYEE' AND employee_id = ?))
       ORDER BY CASE scope WHEN 'EMPLOYEE' THEN 0 ELSE 1 END, effective_from DESC, version DESC
       LIMIT 1`,
    )
    .bind(period, employeeId ?? '')
    .first<{ id: string }>();
  let id = row?.id;
  if (!id) {
    const any = await db
      .prepare(`SELECT id FROM commission_policies WHERE scope = 'GLOBAL' ORDER BY effective_from ASC, version ASC LIMIT 1`)
      .first<{ id: string }>();
    id = any?.id;
  }
  if (!id) throw new Error('Chưa có chính sách hoa hồng nào được cấu hình');
  const loaded = await loadPolicyById(db, id);
  if (!loaded) throw new Error('Không tải được chính sách hoa hồng');
  return loaded;
}

export interface ComputedCommission {
  employeeId: string;
  period: string;
  policy: LoadedPolicy;
  result: CommissionResult;
  adsExpenseIds: string[];
}

/** Aggregate confirmed/approved data for one employee + month and run the pure engine. */
export async function computeCommission(
  db: D1Database,
  employeeId: string,
  period: string,
  existingCommissionId?: string | null,
): Promise<ComputedCommission> {
  const policy = await resolvePolicy(db, period, employeeId);

  const paymentsQ = db
    .prepare(
      `SELECT t.source_id, s.code AS source_code, s.name AS source_name, t.transaction_type,
              COALESCE(SUM(CASE WHEN p.kind = 'PAYMENT' THEN p.amount ELSE 0 END), 0) AS collected,
              COALESCE(SUM(CASE WHEN p.kind = 'PAYMENT' THEN p.ads_pass_through ELSE 0 END), 0) AS ads_pass_through,
              COALESCE(SUM(CASE WHEN p.kind = 'REFUND' THEN p.amount ELSE 0 END), 0) AS refunds,
              COUNT(*) AS cnt
       FROM transaction_payments p
       JOIN customer_transactions t ON t.id = p.transaction_id
       JOIN customer_sources s ON s.id = t.source_id
       WHERE t.owner_employee_id = ? AND p.period = ? AND p.status = 'CONFIRMED'
         AND t.approval_status = 'APPROVED' AND t.status != 'CANCELLED'
       GROUP BY t.source_id, t.transaction_type`,
    )
    .bind(employeeId, period);
  const expensesQ = db
    .prepare(
      `SELECT t.source_id, s.code AS source_code, s.name AS source_name, t.transaction_type,
              COALESCE(SUM(e.amount), 0) AS expenses
       FROM transaction_expenses e
       JOIN customer_transactions t ON t.id = e.transaction_id
       JOIN customer_sources s ON s.id = t.source_id
       WHERE t.owner_employee_id = ? AND e.period = ? AND e.status = 'APPROVED'
         AND t.approval_status = 'APPROVED' AND t.status != 'CANCELLED'
       GROUP BY t.source_id, t.transaction_type`,
    )
    .bind(employeeId, period);

  const [payRes, expRes] = await db.batch([paymentsQ, expensesQ]);
  const groups = new Map<string, RevenueGroup>();
  const keyOf = (sourceId: string, type: string) => `${sourceId}|${type}`;
  type Row = {
    source_id: string;
    source_code: string;
    source_name: string;
    transaction_type: 'NEW' | 'RENEWAL';
  };
  const ensure = (r: Row) => {
    const k = keyOf(r.source_id, r.transaction_type);
    let g = groups.get(k);
    if (!g) {
      g = {
        sourceId: r.source_id,
        sourceCode: r.source_code,
        sourceName: r.source_name,
        transactionType: r.transaction_type,
        collected: 0,
        adsPassThrough: 0,
        expenses: 0,
        refunds: 0,
        adsDeduction: 0,
        paymentCount: 0,
      };
      groups.set(k, g);
    }
    return g;
  };
  for (const r of (payRes!.results ?? []) as Array<
    Row & { collected: number; ads_pass_through: number; refunds: number; cnt: number }
  >) {
    const g = ensure(r);
    g.collected += r.collected;
    g.adsPassThrough += r.ads_pass_through;
    g.refunds += r.refunds;
    g.paymentCount = (g.paymentCount ?? 0) + r.cnt;
  }
  for (const r of (expRes!.results ?? []) as Array<Row & { expenses: number }>) {
    ensure(r).expenses += r.expenses;
  }

  const adsExpenseIds: string[] = [];
  if (policy.row.ads_deduction_mode === 'DEDUCT_APPROVED') {
    const { results } = await db
      .prepare(
        `SELECT a.id, a.amount FROM ads_expenses a
         JOIN ads_budgets b ON b.id = a.budget_id
         WHERE a.employee_id = ? AND b.period = ? AND a.status = 'APPROVED'
           AND (a.deducted_in_commission_id IS NULL OR a.deducted_in_commission_id = ?)
           AND NOT EXISTS (
             SELECT 1 FROM transaction_expenses te
             WHERE te.ads_expense_id = a.id AND te.status != 'REJECTED'
           )`,
      )
      .bind(employeeId, period, existingCommissionId ?? '')
      .all<{ id: string; amount: number }>();
    const total = (results ?? []).reduce((s, r) => s + r.amount, 0);
    if (total > 0) {
      const src = await db
        .prepare('SELECT id, code, name FROM customer_sources WHERE code = ?')
        .bind(policy.row.ads_deduction_source_code)
        .first<{ id: string; code: string; name: string }>();
      if (src) {
        ensure({
          source_id: src.id,
          source_code: src.code,
          source_name: src.name,
          transaction_type: 'NEW',
        }).adsDeduction! += total;
        adsExpenseIds.push(...(results ?? []).map((r) => r.id));
      }
    }
  }

  const result = calculateMonthlyCommission([...groups.values()], policy.def);
  return { employeeId, period, policy, result, adsExpenseIds };
}

export interface MonthlyCommissionRow {
  id: string;
  employee_id: string;
  period: string;
  status: string;
  [k: string]: unknown;
}

/**
 * Recalculate and persist one employee/month. Idempotent: the row is unique per
 * (employee, period) and details are replaced in the same D1 batch (transaction).
 * Frozen rows (APPROVED with no change, LOCKED, PAID, CANCELLED) are never overwritten.
 */
export async function recalcAndSave(
  db: D1Database,
  employeeId: string,
  period: string,
): Promise<{ saved: boolean; reason?: string; id?: string; computed?: ComputedCommission }> {
  const existing = await db
    .prepare('SELECT id, status, is_stale FROM monthly_commissions WHERE employee_id = ? AND period = ?')
    .bind(employeeId, period)
    .first<{ id: string; status: string; is_stale: number }>();
  if (existing && !['DRAFT', 'PENDING_APPROVAL'].includes(existing.status)) {
    return { saved: false, reason: existing.status, id: existing.id };
  }

  const computed = await computeCommission(db, employeeId, period, existing?.id);
  const r = computed.result;
  const id = existing?.id ?? randomId();
  const ts = nowInTimezone();

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO monthly_commissions (
           id, employee_id, period, policy_id, policy_version, tier_no, tier_name,
           total_collected, total_ads_pass_through, total_expenses, total_refunds, total_ads_deduction,
           eligible_revenue, negative_eligible, commission_amount, kpi_level, kpi_bonus, warnings,
           is_stale, status, calculated_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'DRAFT', ?, ?, ?)
         ON CONFLICT(employee_id, period) DO UPDATE SET
           policy_id = excluded.policy_id,
           policy_version = excluded.policy_version,
           tier_no = excluded.tier_no,
           tier_name = excluded.tier_name,
           total_collected = excluded.total_collected,
           total_ads_pass_through = excluded.total_ads_pass_through,
           total_expenses = excluded.total_expenses,
           total_refunds = excluded.total_refunds,
           total_ads_deduction = excluded.total_ads_deduction,
           eligible_revenue = excluded.eligible_revenue,
           negative_eligible = excluded.negative_eligible,
           commission_amount = excluded.commission_amount,
           kpi_level = excluded.kpi_level,
           kpi_bonus = excluded.kpi_bonus,
           warnings = excluded.warnings,
           is_stale = 0,
           status = 'DRAFT',
           submitted_by = NULL,
           submitted_at = NULL,
           calculated_at = excluded.calculated_at,
           updated_at = excluded.updated_at
         WHERE monthly_commissions.status IN ('DRAFT', 'PENDING_APPROVAL')`,
      )
      .bind(
        id,
        employeeId,
        period,
        computed.policy.row.id,
        computed.policy.row.version,
        r.tierNo,
        r.tierName,
        r.totalCollected,
        r.totalAdsPassThrough,
        r.totalExpenses,
        r.totalRefunds,
        r.totalAdsDeduction,
        r.eligibleRevenue,
        r.negativeEligible,
        r.commissionAmount,
        r.kpiLevel,
        r.kpiBonus,
        JSON.stringify(r.warnings),
        ts,
        ts,
        ts,
      ),
    db.prepare('DELETE FROM commission_details WHERE monthly_commission_id = ?').bind(id),
  ];
  for (const d of r.details) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO commission_details (
             id, monthly_commission_id, source_id, source_code, source_name, transaction_type,
             collected, ads_pass_through, expenses, refunds, ads_deduction, eligible_revenue,
             rate_bp, commission_amount, excluded
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          randomId(),
          id,
          d.sourceId,
          d.sourceCode,
          d.sourceName,
          d.transactionType,
          d.collected,
          d.adsPassThrough,
          d.expenses,
          d.refunds,
          d.adsDeduction,
          d.eligibleRevenue,
          d.rateBp,
          d.commissionAmount,
          d.excluded ? 1 : 0,
        ),
    );
  }
  await db.batch(stmts);
  return { saved: true, id, computed };
}

/** Employees that need a commission row for this period. */
export async function employeesForPeriod(db: D1Database, period: string): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT t.owner_employee_id AS id
         FROM transaction_payments p JOIN customer_transactions t ON t.id = p.transaction_id
         WHERE p.period = ? AND t.owner_employee_id IS NOT NULL
       UNION
       SELECT DISTINCT t.owner_employee_id
         FROM transaction_expenses e JOIN customer_transactions t ON t.id = e.transaction_id
         WHERE e.period = ? AND t.owner_employee_id IS NOT NULL
       UNION
       SELECT employee_id FROM monthly_commissions WHERE period = ?
       UNION
       SELECT id FROM employees WHERE status = 'ACTIVE' AND income_type != 'SALARY'`,
    )
    .bind(period, period, period)
    .all<{ id: string }>();
  return (results ?? []).map((r) => r.id).filter(Boolean);
}

/** Recompute transaction.status from its confirmed payments/refunds. Keeps CANCELLED. */
export async function refreshTransactionStatus(db: D1Database, transactionId: string) {
  const t = await db
    .prepare('SELECT id, status, contract_value FROM customer_transactions WHERE id = ?')
    .bind(transactionId)
    .first<{ id: string; status: string; contract_value: number }>();
  if (!t || t.status === 'CANCELLED') return;
  const sums = await db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN kind = 'PAYMENT' THEN amount ELSE 0 END), 0) AS paid,
         COALESCE(SUM(CASE WHEN kind = 'REFUND' THEN amount ELSE 0 END), 0) AS refunded
       FROM transaction_payments WHERE transaction_id = ? AND status = 'CONFIRMED'`,
    )
    .bind(transactionId)
    .first<{ paid: number; refunded: number }>();
  const paid = sums?.paid ?? 0;
  const refunded = sums?.refunded ?? 0;
  let status = 'UNPAID';
  if (paid > 0 && refunded >= paid) status = 'REFUNDED';
  else if (paid > 0 && t.contract_value > 0 && paid - refunded >= t.contract_value) status = 'PAID';
  else if (paid > 0 && t.contract_value === 0) status = 'PAID';
  else if (paid > 0) status = 'PARTIAL';
  if (status !== t.status) {
    await db
      .prepare('UPDATE customer_transactions SET status = ?, updated_at = ? WHERE id = ?')
      .bind(status, nowInTimezone(), transactionId)
      .run();
  }
}
