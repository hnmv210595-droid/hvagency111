import { Hono } from 'hono';
import { isValidPeriod, LABELS, previousPeriod } from '../../../shared/biz';
import { jsonError } from '../../lib/audit';
import { canSeeEmployee, currentPeriod, scopeClause, type BizApp, type BizCtx } from '../../lib/biz/context';

export const bizReportRoutes = new Hono<BizApp>();

type ColType = 'text' | 'money' | 'number' | 'date' | 'percent_bp';
interface Column {
  key: string;
  label: string;
  type?: ColType;
}
interface Report {
  title: string;
  columns: Column[];
  rows: Array<Record<string, unknown>>;
  totals?: Record<string, number>;
}

const REPORTS: Record<string, string> = {
  revenue: 'Báo cáo doanh thu',
  expenses: 'Báo cáo chi phí',
  commission_staff: 'Bảng hoa hồng nhân viên',
  commission_ctv: 'Bảng hoa hồng CTV',
  kpi: 'Báo cáo KPI',
  ads: 'Báo cáo ngân sách Ads',
  payroll: 'Bảng lương tổng hợp',
  payslip: 'Phiếu thu nhập cá nhân',
  reconciliation: 'Báo cáo đối soát tháng',
};

function range(c: BizCtx) {
  const cur = currentPeriod();
  const p = c.req.query('period');
  const from = c.req.query('from') ?? p ?? cur;
  const to = c.req.query('to') ?? p ?? cur;
  if (!isValidPeriod(from) || !isValidPeriod(to) || from > to) return null;
  return { from, to };
}

function sumCols(rows: Array<Record<string, unknown>>, cols: Column[]) {
  const totals: Record<string, number> = {};
  for (const col of cols) {
    if (col.type === 'money') totals[col.key] = rows.reduce((s, r) => s + Number(r[col.key] ?? 0), 0);
  }
  return totals;
}

function extraFilters(c: BizCtx, map: Array<[string, string]>, clauses: string[], binds: unknown[]) {
  for (const [param, col] of map) {
    const v = c.req.query(param);
    if (v) {
      clauses.push(`${col} = ?`);
      binds.push(v);
    }
  }
}

bizReportRoutes.get('/reports', (c) => c.json({ data: Object.entries(REPORTS).map(([key, title]) => ({ key, title })) }));

bizReportRoutes.get('/reports/:type', async (c) => {
  const type = c.req.param('type') ?? '';
  if (!REPORTS[type]) return jsonError('Loại báo cáo không tồn tại', 404);
  const r = range(c);
  if (!r) return jsonError('Khoảng kỳ không hợp lệ (YYYY-MM)', 400);
  const db = c.env.DB;
  const biz = c.get('biz');
  const title = `${REPORTS[type]} (${r.from === r.to ? r.from : `${r.from} → ${r.to}`})`;
  let report: Report;

  if (type === 'revenue') {
    const clauses = ["p.status = 'CONFIRMED'", 'p.period >= ?', 'p.period <= ?'];
    const binds: unknown[] = [r.from, r.to];
    scopeClause(c, 't.owner_employee_id', clauses, binds);
    extraFilters(c, [['employee_id', 't.owner_employee_id'], ['source_id', 't.source_id'], ['platform', 't.platform'], ['tx_status', 't.status'], ['department', 'e.department']], clauses, binds);
    const { results } = await db
      .prepare(
        `SELECT p.payment_date, p.period, t.transaction_code, cu.customer_code, cu.name AS customer_name, s.name AS source_name,
                t.platform, e.name AS owner_name, p.kind, p.amount, p.ads_pass_through,
                CASE WHEN p.kind='PAYMENT' THEN p.amount - p.ads_pass_through ELSE -p.amount END AS net_amount,
                p.reference_code, t.status AS tx_status
         FROM transaction_payments p JOIN customer_transactions t ON t.id = p.transaction_id
         JOIN customers cu ON cu.id = t.customer_id JOIN customer_sources s ON s.id = t.source_id
         LEFT JOIN employees e ON e.id = t.owner_employee_id
         WHERE ${clauses.join(' AND ')} ORDER BY p.payment_date`,
      )
      .bind(...binds)
      .all<Record<string, unknown>>();
    const columns: Column[] = [
      { key: 'payment_date', label: 'Ngày thanh toán', type: 'date' },
      { key: 'period', label: 'Kỳ' },
      { key: 'transaction_code', label: 'Mã HĐ' },
      { key: 'customer_code', label: 'Mã KH' },
      { key: 'customer_name', label: 'Khách hàng' },
      { key: 'source_name', label: 'Nguồn' },
      { key: 'platform', label: 'Nền tảng' },
      { key: 'owner_name', label: 'Nhân sự' },
      { key: 'kind', label: 'Loại' },
      { key: 'amount', label: 'Số tiền', type: 'money' },
      { key: 'ads_pass_through', label: 'Ngân sách QC thu hộ', type: 'money' },
      { key: 'net_amount', label: 'Doanh thu thuần', type: 'money' },
      { key: 'reference_code', label: 'Chứng từ' },
      { key: 'tx_status', label: 'TT giao dịch' },
    ];
    const rows = (results ?? []).map((x) => ({
      ...x,
      kind: x.kind === 'REFUND' ? 'Hoàn tiền' : 'Thu tiền',
      platform: LABELS.platform[x.platform as keyof typeof LABELS.platform] ?? '',
      tx_status: LABELS.transactionStatus[x.tx_status as keyof typeof LABELS.transactionStatus] ?? x.tx_status,
    }));
    report = { title, columns, rows, totals: sumCols(rows, columns) };
  } else if (type === 'expenses') {
    const clauses = ["x.status = 'APPROVED'", 'x.period >= ?', 'x.period <= ?'];
    const binds: unknown[] = [r.from, r.to];
    scopeClause(c, 't.owner_employee_id', clauses, binds);
    extraFilters(c, [['employee_id', 't.owner_employee_id'], ['source_id', 't.source_id']], clauses, binds);
    const { results } = await db
      .prepare(
        `SELECT x.expense_date, x.period, t.transaction_code, cu.name AS customer_name, e.name AS owner_name, x.category, x.amount, x.note
         FROM transaction_expenses x JOIN customer_transactions t ON t.id = x.transaction_id
         JOIN customers cu ON cu.id = t.customer_id LEFT JOIN employees e ON e.id = t.owner_employee_id
         WHERE ${clauses.join(' AND ')} ORDER BY x.expense_date`,
      )
      .bind(...binds)
      .all<Record<string, unknown>>();
    const columns: Column[] = [
      { key: 'expense_date', label: 'Ngày', type: 'date' },
      { key: 'period', label: 'Kỳ' },
      { key: 'transaction_code', label: 'Mã HĐ' },
      { key: 'customer_name', label: 'Khách hàng' },
      { key: 'owner_name', label: 'Nhân sự' },
      { key: 'category', label: 'Danh mục' },
      { key: 'amount', label: 'Số tiền', type: 'money' },
      { key: 'note', label: 'Ghi chú' },
    ];
    report = { title, columns, rows: results ?? [], totals: sumCols(results ?? [], columns) };
  } else if (type === 'commission_staff' || type === 'commission_ctv' || type === 'kpi') {
    const clauses = ['m.period >= ?', 'm.period <= ?'];
    const binds: unknown[] = [r.from, r.to];
    scopeClause(c, 'm.employee_id', clauses, binds);
    extraFilters(c, [['employee_id', 'm.employee_id'], ['status', 'm.status'], ['department', 'e.department']], clauses, binds);
    if (type === 'commission_ctv') clauses.push("e.income_type = 'COMMISSION_ONLY'");
    if (type === 'commission_staff') clauses.push("e.income_type != 'COMMISSION_ONLY'");
    const { results } = await db
      .prepare(
        `SELECT m.period, e.employee_code, e.name AS employee_name, e.department, m.total_collected, m.total_ads_pass_through,
                m.total_expenses, m.total_refunds, m.eligible_revenue, m.tier_name, m.commission_amount, m.kpi_level, m.kpi_bonus,
                m.commission_amount + m.kpi_bonus AS total_income, m.status, m.policy_version
         FROM monthly_commissions m JOIN employees e ON e.id = m.employee_id
         WHERE ${clauses.join(' AND ')} ORDER BY m.period, e.name`,
      )
      .bind(...binds)
      .all<Record<string, unknown>>();
    const rows = (results ?? []).map((x) => ({
      ...x,
      status: LABELS.commission[x.status as keyof typeof LABELS.commission] ?? x.status,
      kpi_level: x.kpi_level ? `KPI ${x.kpi_level}` : 'Chưa đạt',
    }));
    const columns: Column[] =
      type === 'kpi'
        ? [
            { key: 'period', label: 'Kỳ' },
            { key: 'employee_code', label: 'Mã NS' },
            { key: 'employee_name', label: 'Họ tên' },
            { key: 'department', label: 'Phòng ban' },
            { key: 'eligible_revenue', label: 'DT đủ điều kiện', type: 'money' },
            { key: 'kpi_level', label: 'Mức KPI' },
            { key: 'kpi_bonus', label: 'Thưởng KPI', type: 'money' },
            { key: 'status', label: 'Trạng thái' },
          ]
        : [
            { key: 'period', label: 'Kỳ' },
            { key: 'employee_code', label: 'Mã NS' },
            { key: 'employee_name', label: 'Họ tên' },
            { key: 'department', label: 'Phòng ban' },
            { key: 'total_collected', label: 'Thực thu', type: 'money' },
            { key: 'total_ads_pass_through', label: 'QC thu hộ', type: 'money' },
            { key: 'total_expenses', label: 'Chi phí trực tiếp', type: 'money' },
            { key: 'total_refunds', label: 'Hoàn tiền', type: 'money' },
            { key: 'eligible_revenue', label: 'DT đủ điều kiện', type: 'money' },
            { key: 'tier_name', label: 'Bậc' },
            { key: 'commission_amount', label: 'Hoa hồng', type: 'money' },
            { key: 'kpi_bonus', label: 'Thưởng KPI', type: 'money' },
            { key: 'total_income', label: 'Tổng HH + KPI', type: 'money' },
            { key: 'status', label: 'Trạng thái' },
            { key: 'policy_version', label: 'Phiên bản CS', type: 'number' },
          ];
    report = { title, columns, rows, totals: sumCols(rows, columns) };
  } else if (type === 'ads') {
    const clauses = ['b.period >= ?', 'b.period <= ?'];
    const binds: unknown[] = [r.from, r.to];
    scopeClause(c, 'b.employee_id', clauses, binds);
    extraFilters(c, [['employee_id', 'b.employee_id']], clauses, binds);
    const { results } = await db
      .prepare(
        `SELECT b.period, e.employee_code, e.name AS employee_name, b.allocated_amount, b.status,
           COALESCE((SELECT SUM(a.amount) FROM ads_expenses a WHERE a.budget_id = b.id AND a.status='APPROVED'),0) AS used_amount,
           b.leads_count, b.potential_count, b.closed_count
         FROM ads_budgets b JOIN employees e ON e.id = b.employee_id WHERE ${clauses.join(' AND ')} ORDER BY b.period, e.name`,
      )
      .bind(...binds)
      .all<Record<string, unknown>>();
    const rows = (results ?? []).map((x) => {
      const used = Number(x.used_amount);
      const alloc = Number(x.allocated_amount);
      return {
        ...x,
        remaining_amount: x.status === 'REVOKED' ? 0 : Math.max(0, alloc - used),
        cost_per_lead: Number(x.leads_count) ? Math.round(used / Number(x.leads_count)) : 0,
        cost_per_customer: Number(x.closed_count) ? Math.round(used / Number(x.closed_count)) : 0,
        status: LABELS.adsBudgetStatus[x.status as keyof typeof LABELS.adsBudgetStatus] ?? x.status,
      };
    });
    const columns: Column[] = [
      { key: 'period', label: 'Kỳ' },
      { key: 'employee_code', label: 'Mã NS' },
      { key: 'employee_name', label: 'Họ tên' },
      { key: 'allocated_amount', label: 'Được cấp', type: 'money' },
      { key: 'used_amount', label: 'Đã dùng', type: 'money' },
      { key: 'remaining_amount', label: 'Còn lại', type: 'money' },
      { key: 'leads_count', label: 'Data', type: 'number' },
      { key: 'potential_count', label: 'KH tiềm năng', type: 'number' },
      { key: 'closed_count', label: 'KH chốt', type: 'number' },
      { key: 'cost_per_lead', label: 'Chi phí/data', type: 'money' },
      { key: 'cost_per_customer', label: 'Chi phí/KH', type: 'money' },
      { key: 'status', label: 'Trạng thái' },
    ];
    report = { title, columns, rows, totals: sumCols(rows, columns) };
  } else if (type === 'payroll' || type === 'payslip') {
    const clauses = ["printf('%04d-%02d', p.year, p.month) >= ?", "printf('%04d-%02d', p.year, p.month) <= ?"];
    const binds: unknown[] = [r.from, r.to];
    if (type === 'payslip') {
      const emp = c.req.query('employee_id') || biz.employeeId;
      if (!emp || !canSeeEmployee(c, emp)) return jsonError('Chọn nhân sự hợp lệ', 400);
      clauses.push('p.employee_id = ?');
      binds.push(emp);
      if (biz.role === 'STAFF') {
        // Giữ quy tắc hiện hành: nhân viên chỉ xem lương tháng này và tháng trước
        const cur = currentPeriod();
        const prev = previousPeriod(cur);
        clauses.push("printf('%04d-%02d', p.year, p.month) IN (?, ?)");
        binds.push(cur, prev);
      }
    } else {
      if (biz.role !== 'ADMIN' && biz.role !== 'ACCOUNTANT') return jsonError('Chỉ Admin/Kế toán xem bảng lương tổng hợp', 403);
      extraFilters(c, [['employee_id', 'p.employee_id'], ['department', 'e.department']], clauses, binds);
    }
    const { results } = await db
      .prepare(
        `SELECT printf('%04d-%02d', p.year, p.month) AS period, e.employee_code, e.name AS employee_name, p.income_type,
                p.paid_days, p.base_salary_paid, p.allowance, p.commission AS legacy_commission, p.sales_commission, p.kpi_bonus,
                p.other_bonus, p.commission_adjustment, p.gross_income, p.social_insurance, p.other_deductions,
                p.advance_payment, p.net_salary, p.status
         FROM payrolls p JOIN employees e ON e.id = p.employee_id WHERE ${clauses.join(' AND ')} ORDER BY period, e.name`,
      )
      .bind(...binds)
      .all<Record<string, unknown>>();
    const rows = (results ?? []).map((x) => ({
      ...x,
      income_type: LABELS.incomeType[x.income_type as keyof typeof LABELS.incomeType] ?? x.income_type,
      base_salary_paid: Math.round(Number(x.base_salary_paid)),
      legacy_commission: Math.round(Number(x.legacy_commission)),
      gross_income: Math.round(Number(x.gross_income)),
      social_insurance: Math.round(Number(x.social_insurance)),
      other_deductions: Math.round(Number(x.other_deductions)),
      net_salary: Math.round(Number(x.net_salary)),
    }));
    const columns: Column[] = [
      { key: 'period', label: 'Kỳ' },
      { key: 'employee_code', label: 'Mã NS' },
      { key: 'employee_name', label: 'Họ tên' },
      { key: 'income_type', label: 'Hình thức' },
      { key: 'paid_days', label: 'Ngày công', type: 'number' },
      { key: 'base_salary_paid', label: 'Lương chấm công', type: 'money' },
      { key: 'allowance', label: 'Phụ cấp', type: 'money' },
      { key: 'legacy_commission', label: 'HH % DT (cũ)', type: 'money' },
      { key: 'sales_commission', label: 'Hoa hồng', type: 'money' },
      { key: 'kpi_bonus', label: 'Thưởng KPI', type: 'money' },
      { key: 'other_bonus', label: 'Thưởng khác', type: 'money' },
      { key: 'commission_adjustment', label: 'Điều chỉnh', type: 'money' },
      { key: 'gross_income', label: 'Tổng thu nhập', type: 'money' },
      { key: 'social_insurance', label: 'BHXH', type: 'money' },
      { key: 'other_deductions', label: 'Khấu trừ', type: 'money' },
      { key: 'advance_payment', label: 'Tạm ứng', type: 'money' },
      { key: 'net_salary', label: 'Thực nhận', type: 'money' },
      { key: 'status', label: 'Trạng thái' },
    ];
    report = { title, columns, rows, totals: sumCols(rows, columns) };
  } else {
    // reconciliation
    const clauses = ['m.period >= ?', 'm.period <= ?'];
    const binds: unknown[] = [r.from, r.to];
    scopeClause(c, 'm.employee_id', clauses, binds);
    extraFilters(c, [['employee_id', 'm.employee_id']], clauses, binds);
    const { results } = await db
      .prepare(
        `SELECT m.period, e.employee_code, e.name AS employee_name, m.eligible_revenue, m.commission_amount, m.kpi_bonus,
           COALESCE((SELECT SUM(a.amount) FROM commission_adjustments a WHERE a.employee_id = m.employee_id AND a.period = m.period AND a.status = 'APPROVED'), 0) AS adjustments,
           COALESCE(cp.amount, 0) AS paid_amount, cp.paid_date, cp.reference, m.status
         FROM monthly_commissions m JOIN employees e ON e.id = m.employee_id
         LEFT JOIN commission_payments cp ON cp.monthly_commission_id = m.id
         WHERE ${clauses.join(' AND ')} ORDER BY m.period, e.name`,
      )
      .bind(...binds)
      .all<Record<string, unknown>>();
    const rows = (results ?? []).map((x) => {
      const payable = Number(x.commission_amount) + Number(x.kpi_bonus) + Number(x.adjustments);
      return {
        ...x,
        payable,
        difference: payable - Number(x.paid_amount),
        status: LABELS.commission[x.status as keyof typeof LABELS.commission] ?? x.status,
      };
    });
    const columns: Column[] = [
      { key: 'period', label: 'Kỳ' },
      { key: 'employee_code', label: 'Mã NS' },
      { key: 'employee_name', label: 'Họ tên' },
      { key: 'eligible_revenue', label: 'DT đủ điều kiện', type: 'money' },
      { key: 'commission_amount', label: 'Hoa hồng', type: 'money' },
      { key: 'kpi_bonus', label: 'KPI', type: 'money' },
      { key: 'adjustments', label: 'Điều chỉnh', type: 'money' },
      { key: 'payable', label: 'Phải trả', type: 'money' },
      { key: 'paid_amount', label: 'Đã trả', type: 'money' },
      { key: 'difference', label: 'Chênh lệch', type: 'money' },
      { key: 'paid_date', label: 'Ngày trả', type: 'date' },
      { key: 'reference', label: 'Chứng từ' },
      { key: 'status', label: 'Trạng thái' },
    ];
    report = { title, columns, rows, totals: sumCols(rows, columns) };
  }

  return c.json({ data: report });
});
