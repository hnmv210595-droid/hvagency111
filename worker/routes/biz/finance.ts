import { Hono } from 'hono';
import { z } from 'zod';
import { isValidPeriod, periodOf } from '../../../shared/biz';
import { jsonError } from '../../lib/audit';
import { randomId } from '../../lib/crypto';
import {
  bizAudit,
  canSeeEmployee,
  FROZEN_MSG,
  isCommissionFrozen,
  markCommissionStale,
  now,
  pageParams,
  parseJson,
  requireBiz,
  scopeClause,
  type BizApp,
  type BizCtx,
} from '../../lib/biz/context';
import { refreshTransactionStatus, resolvePolicy } from '../../lib/biz/engine';

export const bizFinanceRoutes = new Hono<BizApp>();

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày phải dạng YYYY-MM-DD');
const money = z.number().int().min(1).max(1_000_000_000_000);
const optPeriod = z
  .string()
  .refine(isValidPeriod, 'Kỳ phải dạng YYYY-MM')
  .nullable()
  .optional();

type TxRow = { id: string; owner_employee_id: string | null; status: string; contract_value: number };

async function loadTx(c: BizCtx, id: string): Promise<TxRow | null> {
  const t = await c.env.DB.prepare('SELECT id, owner_employee_id, status, contract_value FROM customer_transactions WHERE id = ?')
    .bind(id)
    .first<TxRow>();
  if (!t || !canSeeEmployee(c, t.owner_employee_id)) return null;
  return t;
}

function filters(c: BizCtx, alias: string, clauses: string[], binds: unknown[]) {
  scopeClause(c, 't.owner_employee_id', clauses, binds);
  const period = c.req.query('period');
  if (period) {
    clauses.push(`${alias}.period = ?`);
    binds.push(period);
  }
  const from = c.req.query('from');
  const to = c.req.query('to');
  if (from && isValidPeriod(from)) {
    clauses.push(`${alias}.period >= ?`);
    binds.push(from);
  }
  if (to && isValidPeriod(to)) {
    clauses.push(`${alias}.period <= ?`);
    binds.push(to);
  }
  for (const [param, col] of [
    ['status', `${alias}.status`],
    ['transaction_id', `${alias}.transaction_id`],
    ['employee_id', 't.owner_employee_id'],
    ['source_id', 't.source_id'],
    ['platform', 't.platform'],
  ] as const) {
    const v = c.req.query(param);
    if (v) {
      clauses.push(`${col} = ?`);
      binds.push(v);
    }
  }
  const q = c.req.query('q')?.trim();
  if (q) {
    clauses.push('(t.transaction_code LIKE ? OR cu.name LIKE ?)');
    binds.push(`%${q}%`, `%${q}%`);
  }
}

// --------------------------------------------------------------------------
// Payments & refunds (thực thu theo từng lần)
// --------------------------------------------------------------------------
bizFinanceRoutes.get('/payments', async (c) => {
  const { page, limit, offset } = pageParams(c, 100, 1000);
  const clauses: string[] = [];
  const binds: unknown[] = [];
  filters(c, 'p', clauses, binds);
  const kind = c.req.query('kind');
  if (kind) {
    clauses.push('p.kind = ?');
    binds.push(kind);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const base = `FROM transaction_payments p
     JOIN customer_transactions t ON t.id = p.transaction_id
     JOIN customers cu ON cu.id = t.customer_id
     JOIN customer_sources s ON s.id = t.source_id
     LEFT JOIN employees e ON e.id = t.owner_employee_id
     LEFT JOIN users u ON u.id = p.confirmed_by
     ${where}`;
  const total = await c.env.DB.prepare(`SELECT COUNT(*) AS cnt ${base}`).bind(...binds).first<{ cnt: number }>();
  const { results } = await c.env.DB.prepare(
    `SELECT p.*, t.transaction_code, t.transaction_type, t.approval_status AS transaction_approval,
            t.status AS transaction_status, cu.name AS customer_name, cu.customer_code,
            s.name AS source_name, e.name AS owner_name, t.owner_employee_id, u.username AS confirmed_by_name,
            CASE WHEN p.kind = 'PAYMENT' THEN p.amount - p.ads_pass_through ELSE -p.amount END AS net_amount
     ${base}
     ORDER BY p.payment_date DESC, p.created_at DESC LIMIT ? OFFSET ?`,
  )
    .bind(...binds, limit, offset)
    .all();
  return c.json({ data: results ?? [], total: total?.cnt ?? 0, page, limit });
});

const paymentSchema = z.object({
  transaction_id: z.string().min(1),
  kind: z.enum(['PAYMENT', 'REFUND']).default('PAYMENT'),
  payment_date: date,
  period: optPeriod,
  amount: money,
  ads_pass_through: z.number().int().min(0).max(1_000_000_000_000).default(0),
  reference_code: z.string().max(100).nullable().optional(),
  note: z.string().max(2000).nullable().optional(),
  attachment_url: z.string().url().max(1000).nullable().optional().or(z.literal('')),
  force: z.boolean().optional(),
});

bizFinanceRoutes.post('/payments', async (c) => {
  const parsed = await parseJson(c, paymentSchema);
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;
  const db = c.env.DB;
  const t = await loadTx(c, b.transaction_id);
  if (!t) return jsonError('Không tìm thấy giao dịch', 404);
  if (t.status === 'CANCELLED') return jsonError('Giao dịch đã hủy, không thể ghi nhận thanh toán', 409);
  if (b.kind === 'REFUND' && b.ads_pass_through > 0) return jsonError('Khoản hoàn tiền không có ngân sách thu hộ', 400);
  if (b.ads_pass_through > b.amount) return jsonError('Ngân sách quảng cáo thu hộ không được lớn hơn số tiền thực thu', 400);
  const period = b.period || periodOf(b.payment_date);
  if (await isCommissionFrozen(db, t.owner_employee_id, period)) return jsonError(FROZEN_MSG, 409);

  if (b.kind === 'REFUND') {
    const sums = await db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN kind='PAYMENT' THEN amount ELSE 0 END),0) AS paid,
                COALESCE(SUM(CASE WHEN kind='REFUND' THEN amount ELSE 0 END),0) AS refunded
         FROM transaction_payments WHERE transaction_id = ? AND status != 'REJECTED'`,
      )
      .bind(t.id)
      .first<{ paid: number; refunded: number }>();
    if ((sums?.refunded ?? 0) + b.amount > (sums?.paid ?? 0)) {
      return jsonError('Tổng hoàn tiền vượt quá số đã thu của giao dịch (chống khấu trừ trùng)', 400);
    }
  }

  // Chống trùng: cùng giao dịch, cùng ngày, cùng số tiền, cùng loại
  if (!b.force) {
    const dup = await db
      .prepare(
        `SELECT id FROM transaction_payments WHERE transaction_id = ? AND kind = ? AND payment_date = ? AND amount = ? AND status != 'REJECTED'`,
      )
      .bind(t.id, b.kind, b.payment_date, b.amount)
      .first();
    if (dup) {
      return jsonError('Đã có khoản thu cùng ngày, cùng số tiền cho giao dịch này. Nếu đúng là 2 lần thu, gửi lại với "force".', 409, { duplicate_id: (dup as { id: string }).id });
    }
  }

  const id = randomId();
  const ts = now();
  try {
    await db
      .prepare(
        `INSERT INTO transaction_payments (id, transaction_id, kind, payment_date, period, amount, ads_pass_through,
           reference_code, status, note, attachment_url, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        t.id,
        b.kind,
        b.payment_date,
        period,
        b.amount,
        b.kind === 'PAYMENT' ? b.ads_pass_through : 0,
        b.reference_code?.trim() || null,
        b.note ?? null,
        b.attachment_url || null,
        c.get('user').id,
        ts,
        ts,
      )
      .run();
  } catch (e) {
    if (String(e).includes('UNIQUE')) return jsonError('Mã chứng từ đã được ghi nhận cho một khoản thu khác (chống trùng lặp)', 409);
    throw e;
  }
  await bizAudit(c, b.kind === 'REFUND' ? 'CREATE_REFUND' : 'CREATE_PAYMENT', 'payment', id, { after: { ...b, period } });
  return c.json({ data: await db.prepare('SELECT * FROM transaction_payments WHERE id = ?').bind(id).first() }, 201);
});

/** Bước 3: Kế toán / Admin xác nhận doanh thu thực thu. */
bizFinanceRoutes.post('/payments/:id/:action{confirm|reject}', requireBiz('ADMIN', 'ACCOUNTANT'), async (c) => {
  const id = (c.req.param('id') ?? '');
  const action = (c.req.param('action') ?? '');
  const db = c.env.DB;
  const biz = c.get('biz');
  const p = await db.prepare('SELECT * FROM transaction_payments WHERE id = ?').bind(id).first<{
    id: string;
    transaction_id: string;
    status: string;
    period: string;
  }>();
  if (!p) return jsonError('Không tìm thấy khoản thu', 404);
  const t = await db.prepare('SELECT owner_employee_id FROM customer_transactions WHERE id = ?').bind(p.transaction_id).first<{ owner_employee_id: string | null }>();
  if (biz.role !== 'ADMIN' && t?.owner_employee_id === biz.employeeId) {
    return jsonError('Không được tự xác nhận doanh thu của chính mình', 403);
  }
  if (await isCommissionFrozen(db, t?.owner_employee_id ?? null, p.period)) return jsonError(FROZEN_MSG, 409);
  const status = action === 'confirm' ? 'CONFIRMED' : 'REJECTED';
  if (p.status === status) return jsonError('Trạng thái không đổi', 409);
  const ts = now();
  try {
    await db
      .prepare('UPDATE transaction_payments SET status = ?, confirmed_by = ?, confirmed_at = ?, updated_at = ? WHERE id = ?')
      .bind(status, c.get('user').id, ts, ts, id)
      .run();
  } catch (e) {
    if (String(e).includes('UNIQUE')) return jsonError('Mã chứng từ bị trùng với khoản thu khác', 409);
    throw e;
  }
  await refreshTransactionStatus(db, p.transaction_id);
  await markCommissionStale(db, t?.owner_employee_id ?? null, p.period);
  await bizAudit(c, action === 'confirm' ? 'CONFIRM_PAYMENT' : 'REJECT_PAYMENT', 'payment', id, {
    before: { status: p.status },
    after: { status },
  });
  return c.json({ data: await db.prepare('SELECT * FROM transaction_payments WHERE id = ?').bind(id).first() });
});

bizFinanceRoutes.delete('/payments/:id', async (c) => {
  const id = (c.req.param('id') ?? '');
  const db = c.env.DB;
  const p = await db.prepare('SELECT * FROM transaction_payments WHERE id = ?').bind(id).first<{
    transaction_id: string;
    status: string;
    created_by: string | null;
  }>();
  if (!p) return jsonError('Không tìm thấy khoản thu', 404);
  const t = await loadTx(c, p.transaction_id);
  if (!t) return jsonError('Không tìm thấy khoản thu', 404);
  if (p.status !== 'PENDING') return jsonError('Chỉ xóa được khoản thu đang chờ xác nhận', 409);
  const role = c.get('biz').role;
  if (role === 'STAFF' && p.created_by !== c.get('user').id) return jsonError('Bạn chỉ xóa được khoản do mình tạo', 403);
  await db.prepare('DELETE FROM transaction_payments WHERE id = ?').bind(id).run();
  await bizAudit(c, 'DELETE_PAYMENT', 'payment', id, { before: p });
  return c.json({ ok: true });
});

// --------------------------------------------------------------------------
// Direct expenses (chi phí trực tiếp)
// --------------------------------------------------------------------------
bizFinanceRoutes.get('/expenses', async (c) => {
  const { page, limit, offset } = pageParams(c, 100, 1000);
  const clauses: string[] = [];
  const binds: unknown[] = [];
  filters(c, 'x', clauses, binds);
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const base = `FROM transaction_expenses x
     JOIN customer_transactions t ON t.id = x.transaction_id
     JOIN customers cu ON cu.id = t.customer_id
     LEFT JOIN employees e ON e.id = t.owner_employee_id
     LEFT JOIN users u ON u.id = x.approved_by
     ${where}`;
  const total = await c.env.DB.prepare(`SELECT COUNT(*) AS cnt ${base}`).bind(...binds).first<{ cnt: number }>();
  const { results } = await c.env.DB.prepare(
    `SELECT x.*, t.transaction_code, cu.name AS customer_name, e.name AS owner_name, t.owner_employee_id,
            u.username AS approved_by_name
     ${base} ORDER BY x.expense_date DESC, x.created_at DESC LIMIT ? OFFSET ?`,
  )
    .bind(...binds, limit, offset)
    .all();
  return c.json({ data: results ?? [], total: total?.cnt ?? 0, page, limit });
});

const expenseSchema = z.object({
  transaction_id: z.string().min(1),
  expense_date: date,
  period: optPeriod,
  category: z.string().min(1).max(100),
  amount: money,
  ads_expense_id: z.string().nullable().optional(),
  note: z.string().max(2000).nullable().optional(),
  attachment_url: z.string().url().max(1000).nullable().optional().or(z.literal('')),
});

bizFinanceRoutes.post('/expenses', async (c) => {
  const parsed = await parseJson(c, expenseSchema);
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;
  const db = c.env.DB;
  const t = await loadTx(c, b.transaction_id);
  if (!t) return jsonError('Không tìm thấy giao dịch', 404);
  const period = b.period || periodOf(b.expense_date);
  if (await isCommissionFrozen(db, t.owner_employee_id, period)) return jsonError(FROZEN_MSG, 409);

  const policy = await resolvePolicy(db, period, t.owner_employee_id);
  if (policy.expenseCategories.length && !policy.expenseCategories.includes(b.category)) {
    return jsonError(`Danh mục chi phí không nằm trong danh mục được khấu trừ: ${policy.expenseCategories.join(', ')}`, 400);
  }
  if (b.ads_expense_id) {
    const ads = await db.prepare('SELECT id, deducted_in_commission_id FROM ads_expenses WHERE id = ?').bind(b.ads_expense_id).first<{ deducted_in_commission_id: string | null }>();
    if (!ads) return jsonError('Khoản chi Ads không tồn tại', 400);
    if (ads.deducted_in_commission_id) return jsonError('Khoản chi Ads này đã được khấu trừ vào hoa hồng một kỳ đã chốt', 409);
  }
  const id = randomId();
  const ts = now();
  try {
    await db
      .prepare(
        `INSERT INTO transaction_expenses (id, transaction_id, expense_date, period, category, amount, status,
           ads_expense_id, note, attachment_url, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, t.id, b.expense_date, period, b.category, b.amount, b.ads_expense_id || null, b.note ?? null, b.attachment_url || null, c.get('user').id, ts, ts)
      .run();
  } catch (e) {
    if (String(e).includes('UNIQUE')) return jsonError('Khoản chi Ads này đã được gắn vào một chi phí trực tiếp khác (chống khấu trừ hai lần)', 409);
    throw e;
  }
  await bizAudit(c, 'CREATE_EXPENSE', 'expense', id, { after: { ...b, period } });
  return c.json({ data: await db.prepare('SELECT * FROM transaction_expenses WHERE id = ?').bind(id).first() }, 201);
});

bizFinanceRoutes.post('/expenses/:id/:action{approve|reject}', requireBiz('ADMIN', 'ACCOUNTANT'), async (c) => {
  const id = (c.req.param('id') ?? '');
  const action = (c.req.param('action') ?? '');
  const db = c.env.DB;
  const biz = c.get('biz');
  const x = await db.prepare('SELECT * FROM transaction_expenses WHERE id = ?').bind(id).first<{
    transaction_id: string;
    status: string;
    period: string;
  }>();
  if (!x) return jsonError('Không tìm thấy chi phí', 404);
  const t = await db.prepare('SELECT owner_employee_id FROM customer_transactions WHERE id = ?').bind(x.transaction_id).first<{ owner_employee_id: string | null }>();
  if (biz.role !== 'ADMIN' && t?.owner_employee_id === biz.employeeId) return jsonError('Không được tự duyệt chi phí của chính mình', 403);
  if (await isCommissionFrozen(db, t?.owner_employee_id ?? null, x.period)) return jsonError(FROZEN_MSG, 409);
  const status = action === 'approve' ? 'APPROVED' : 'REJECTED';
  const ts = now();
  await db
    .prepare('UPDATE transaction_expenses SET status = ?, approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?')
    .bind(status, c.get('user').id, ts, ts, id)
    .run();
  await markCommissionStale(db, t?.owner_employee_id ?? null, x.period);
  await bizAudit(c, action === 'approve' ? 'APPROVE_EXPENSE' : 'REJECT_EXPENSE', 'expense', id, {
    before: { status: x.status },
    after: { status },
  });
  return c.json({ data: await db.prepare('SELECT * FROM transaction_expenses WHERE id = ?').bind(id).first() });
});

bizFinanceRoutes.delete('/expenses/:id', async (c) => {
  const id = (c.req.param('id') ?? '');
  const db = c.env.DB;
  const x = await db.prepare('SELECT * FROM transaction_expenses WHERE id = ?').bind(id).first<{ transaction_id: string; status: string; created_by: string | null }>();
  if (!x) return jsonError('Không tìm thấy chi phí', 404);
  const t = await loadTx(c, x.transaction_id);
  if (!t) return jsonError('Không tìm thấy chi phí', 404);
  if (x.status !== 'PENDING') return jsonError('Chỉ xóa được chi phí đang chờ duyệt', 409);
  if (c.get('biz').role === 'STAFF' && x.created_by !== c.get('user').id) return jsonError('Bạn chỉ xóa được khoản do mình tạo', 403);
  await db.prepare('DELETE FROM transaction_expenses WHERE id = ?').bind(id).run();
  await bizAudit(c, 'DELETE_EXPENSE', 'expense', id, { before: x });
  return c.json({ ok: true });
});
