import { Hono } from 'hono';
import { z } from 'zod';
import { CUSTOMER_STATUSES, PLATFORMS } from '../../../shared/biz';
import { jsonError } from '../../lib/audit';
import { randomId } from '../../lib/crypto';
import {
  bizAudit,
  canSeeEmployee,
  FROZEN_MSG,
  markCommissionStale,
  now,
  pageParams,
  parseJson,
  requireBiz,
  scopeClause,
  type BizApp,
  type BizCtx,
} from '../../lib/biz/context';

export const bizCustomerRoutes = new Hono<BizApp>();

const dateStr = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày phải dạng YYYY-MM-DD')
  .nullable()
  .optional();

const customerSchema = z.object({
  customer_code: z.string().max(40).optional(),
  name: z.string().min(1).max(200),
  phone: z.string().max(30).nullable().optional(),
  industry: z.string().max(120).nullable().optional(),
  platform: z.enum(PLATFORMS as [string, ...string[]]).nullable().optional(),
  source_id: z.string().min(1),
  owner_employee_id: z.string().min(1).optional(),
  received_date: dateStr,
  closed_date: dateStr,
  status: z.enum(CUSTOMER_STATUSES as [string, ...string[]]).optional(),
  note: z.string().max(2000).nullable().optional(),
});

/** Validate owner against the caller's scope. STAFF can only own their own customers. */
function resolveOwner(c: BizCtx, requested?: string): { ok: true; id: string } | { ok: false; res: Response } {
  const biz = c.get('biz');
  const owner = requested || biz.employeeId;
  if (!owner) return { ok: false, res: jsonError('Cần chọn nhân sự phụ trách', 400) };
  if (!canSeeEmployee(c, owner)) {
    return { ok: false, res: jsonError('Bạn chỉ được gán khách hàng cho bản thân hoặc nhóm của mình', 403) };
  }
  return { ok: true, id: owner };
}

async function nextCode(db: D1Database, prefix: string, table: string, column: string): Promise<string> {
  const row = await db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).first<{ cnt: number }>();
  let n = (row?.cnt ?? 0) + 1;
  for (let i = 0; i < 20; i++) {
    const code = `${prefix}${String(n).padStart(5, '0')}`;
    const exists = await db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ?`).bind(code).first();
    if (!exists) return code;
    n++;
  }
  return `${prefix}${Date.now().toString(36).toUpperCase()}`;
}

async function assertSource(db: D1Database, sourceId: string, requireActive: boolean) {
  const s = await db.prepare('SELECT id, is_active FROM customer_sources WHERE id = ?').bind(sourceId).first<{ id: string; is_active: number }>();
  if (!s) return 'Nguồn khách hàng không tồn tại';
  if (requireActive && !s.is_active) return 'Nguồn khách hàng đã bị vô hiệu hóa';
  return null;
}

// --------------------------------------------------------------------------
// Customers
// --------------------------------------------------------------------------
bizCustomerRoutes.get('/customers', async (c) => {
  const { page, limit, offset } = pageParams(c, 50, 500);
  const clauses: string[] = [];
  const binds: unknown[] = [];
  scopeClause(c, 'cu.owner_employee_id', clauses, binds);
  const q = c.req.query('q')?.trim();
  if (q) {
    clauses.push('(cu.name LIKE ? OR cu.customer_code LIKE ? OR cu.phone LIKE ? OR cu.industry LIKE ?)');
    const like = `%${q}%`;
    binds.push(like, like, like, like);
  }
  for (const [param, col] of [
    ['status', 'cu.status'],
    ['source_id', 'cu.source_id'],
    ['platform', 'cu.platform'],
    ['employee_id', 'cu.owner_employee_id'],
  ] as const) {
    const v = c.req.query(param);
    if (v) {
      clauses.push(`${col} = ?`);
      binds.push(v);
    }
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const total = await c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM customers cu ${where}`).bind(...binds).first<{ cnt: number }>();
  const { results } = await c.env.DB.prepare(
    `SELECT cu.*, s.name AS source_name, s.code AS source_code, e.name AS owner_name, e.department AS owner_department,
       (SELECT COUNT(*) FROM customer_transactions t WHERE t.customer_id = cu.id) AS transaction_count,
       (SELECT COALESCE(SUM(t.contract_value), 0) FROM customer_transactions t WHERE t.customer_id = cu.id AND t.status != 'CANCELLED') AS total_contract_value
     FROM customers cu
     JOIN customer_sources s ON s.id = cu.source_id
     LEFT JOIN employees e ON e.id = cu.owner_employee_id
     ${where}
     ORDER BY cu.created_at DESC
     LIMIT ? OFFSET ?`,
  )
    .bind(...binds, limit, offset)
    .all();
  return c.json({ data: results ?? [], total: total?.cnt ?? 0, page, limit });
});

bizCustomerRoutes.get('/customers/:id', async (c) => {
  const id = (c.req.param('id') ?? '');
  const cu = await c.env.DB.prepare(
    `SELECT cu.*, s.name AS source_name, s.code AS source_code, e.name AS owner_name
     FROM customers cu JOIN customer_sources s ON s.id = cu.source_id
     LEFT JOIN employees e ON e.id = cu.owner_employee_id WHERE cu.id = ?`,
  )
    .bind(id)
    .first<{ owner_employee_id: string | null }>();
  if (!cu || !canSeeEmployee(c, cu.owner_employee_id)) return jsonError('Không tìm thấy khách hàng', 404);
  const { results: transactions } = await c.env.DB.prepare(
    `SELECT t.*, s.name AS source_name FROM customer_transactions t JOIN customer_sources s ON s.id = t.source_id
     WHERE t.customer_id = ? ORDER BY t.created_at DESC`,
  )
    .bind(id)
    .all();
  return c.json({ data: { ...cu, transactions: transactions ?? [] } });
});

bizCustomerRoutes.post('/customers', async (c) => {
  const parsed = await parseJson(c, customerSchema);
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;
  const owner = resolveOwner(c, b.owner_employee_id);
  if (!owner.ok) return owner.res;
  const srcErr = await assertSource(c.env.DB, b.source_id, true);
  if (srcErr) return jsonError(srcErr, 400);

  const db = c.env.DB;
  if (b.phone) {
    const dup = await db
      .prepare('SELECT customer_code, name FROM customers WHERE phone = ? LIMIT 1')
      .bind(b.phone.trim())
      .first<{ customer_code: string; name: string }>();
    if (dup && c.req.query('force') !== '1') {
      return jsonError(
        `Số điện thoại đã thuộc khách hàng ${dup.customer_code} – ${dup.name}. Kiểm tra trùng lặp hoặc gửi lại với force=1.`,
        409,
        { duplicate: dup },
      );
    }
  }

  const id = randomId();
  const code = b.customer_code?.trim() || (await nextCode(db, 'KH', 'customers', 'customer_code'));
  const ts = now();
  try {
    await db
      .prepare(
        `INSERT INTO customers (id, customer_code, name, phone, industry, platform, source_id, owner_employee_id,
           received_date, closed_date, status, note, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        code,
        b.name.trim(),
        b.phone?.trim() || null,
        b.industry ?? null,
        b.platform ?? null,
        b.source_id,
        owner.id,
        b.received_date ?? ts.slice(0, 10),
        b.closed_date ?? null,
        b.status ?? 'NEW',
        b.note ?? null,
        c.get('user').id,
        ts,
        ts,
      )
      .run();
  } catch (e) {
    if (String(e).includes('UNIQUE')) return jsonError('Mã khách hàng đã tồn tại', 409);
    throw e;
  }
  await bizAudit(c, 'CREATE_CUSTOMER', 'customer', id, { after: { ...b, customer_code: code, owner_employee_id: owner.id } });
  return c.json({ data: await db.prepare('SELECT * FROM customers WHERE id = ?').bind(id).first() }, 201);
});

bizCustomerRoutes.put('/customers/:id', async (c) => {
  const id = (c.req.param('id') ?? '');
  const db = c.env.DB;
  const before = await db.prepare('SELECT * FROM customers WHERE id = ?').bind(id).first<{
    owner_employee_id: string | null;
    source_id: string;
    customer_code: string;
  }>();
  if (!before || !canSeeEmployee(c, before.owner_employee_id)) return jsonError('Không tìm thấy khách hàng', 404);
  const parsed = await parseJson(c, customerSchema);
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;
  const role = c.get('biz').role;

  const owner = resolveOwner(c, b.owner_employee_id ?? before.owner_employee_id ?? undefined);
  if (!owner.ok) return owner.res;
  const ownerChanged = owner.id !== before.owner_employee_id;
  const sourceChanged = b.source_id !== before.source_id;
  if ((ownerChanged || sourceChanged) && role === 'STAFF') {
    return jsonError('Chỉ Admin/Leader được đổi nguồn khách hoặc nhân sự phụ trách', 403);
  }
  if (sourceChanged) {
    const srcErr = await assertSource(db, b.source_id, true);
    if (srcErr) return jsonError(srcErr, 400);
  }

  await db
    .prepare(
      `UPDATE customers SET name = ?, phone = ?, industry = ?, platform = ?, source_id = ?, owner_employee_id = ?,
         received_date = ?, closed_date = ?, status = ?, note = ?, updated_at = ? WHERE id = ?`,
    )
    .bind(
      b.name.trim(),
      b.phone?.trim() || null,
      b.industry ?? null,
      b.platform ?? null,
      b.source_id,
      owner.id,
      b.received_date ?? null,
      b.closed_date ?? null,
      b.status ?? 'NEW',
      b.note ?? null,
      now(),
      id,
    )
    .run();
  await bizAudit(c, 'UPDATE_CUSTOMER', 'customer', id, { before, after: b });
  return c.json({ data: await db.prepare('SELECT * FROM customers WHERE id = ?').bind(id).first() });
});

bizCustomerRoutes.delete('/customers/:id', requireBiz('ADMIN'), async (c) => {
  const id = (c.req.param('id') ?? '');
  const before = await c.env.DB.prepare('SELECT * FROM customers WHERE id = ?').bind(id).first();
  if (!before) return jsonError('Không tìm thấy khách hàng', 404);
  const t = await c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM customer_transactions WHERE customer_id = ?').bind(id).first<{ cnt: number }>();
  if ((t?.cnt ?? 0) > 0) return jsonError('Khách hàng đã có giao dịch, không thể xóa. Hãy chuyển trạng thái "Không thành công".', 409);
  await c.env.DB.prepare('DELETE FROM customers WHERE id = ?').bind(id).run();
  await bizAudit(c, 'DELETE_CUSTOMER', 'customer', id, { before });
  return c.json({ ok: true });
});

// --------------------------------------------------------------------------
// Transactions (hợp đồng)
// --------------------------------------------------------------------------
const transactionSchema = z.object({
  transaction_code: z.string().max(60).optional(),
  customer_id: z.string().min(1),
  source_id: z.string().optional(),
  owner_employee_id: z.string().optional(),
  transaction_type: z.enum(['NEW', 'RENEWAL']),
  platform: z.enum(PLATFORMS as [string, ...string[]]).nullable().optional(),
  contract_value: z.number().int().min(0).max(1_000_000_000_000),
  signed_date: dateStr,
  note: z.string().max(2000).nullable().optional(),
  attachment_url: z.string().url().max(1000).nullable().optional().or(z.literal('')),
});

async function lockedPeriodsOfTransaction(db: D1Database, transactionId: string, ownerId: string | null) {
  if (!ownerId) return [] as string[];
  const { results } = await db
    .prepare(
      `SELECT DISTINCT period FROM (
         SELECT period FROM transaction_payments WHERE transaction_id = ? AND status != 'REJECTED'
         UNION SELECT period FROM transaction_expenses WHERE transaction_id = ? AND status != 'REJECTED'
       ) x WHERE period IN (
         SELECT period FROM monthly_commissions WHERE employee_id = ? AND status IN ('LOCKED','PAID')
       )`,
    )
    .bind(transactionId, transactionId, ownerId)
    .all<{ period: string }>();
  return (results ?? []).map((r) => r.period);
}

async function periodsOfTransaction(db: D1Database, transactionId: string) {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT period FROM transaction_payments WHERE transaction_id = ?
       UNION SELECT DISTINCT period FROM transaction_expenses WHERE transaction_id = ?`,
    )
    .bind(transactionId, transactionId)
    .all<{ period: string }>();
  return (results ?? []).map((r) => r.period);
}

async function staleAllPeriods(db: D1Database, transactionId: string, ...owners: Array<string | null>) {
  for (const p of await periodsOfTransaction(db, transactionId)) {
    for (const o of new Set(owners)) await markCommissionStale(db, o, p);
  }
}

bizCustomerRoutes.get('/transactions', async (c) => {
  const { page, limit, offset } = pageParams(c, 50, 500);
  const clauses: string[] = [];
  const binds: unknown[] = [];
  scopeClause(c, 't.owner_employee_id', clauses, binds);
  const q = c.req.query('q')?.trim();
  if (q) {
    clauses.push('(t.transaction_code LIKE ? OR cu.name LIKE ? OR cu.customer_code LIKE ?)');
    const like = `%${q}%`;
    binds.push(like, like, like);
  }
  for (const [param, col] of [
    ['status', 't.status'],
    ['approval_status', 't.approval_status'],
    ['source_id', 't.source_id'],
    ['platform', 't.platform'],
    ['employee_id', 't.owner_employee_id'],
    ['customer_id', 't.customer_id'],
    ['transaction_type', 't.transaction_type'],
  ] as const) {
    const v = c.req.query(param);
    if (v) {
      clauses.push(`${col} = ?`);
      binds.push(v);
    }
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const total = await c.env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM customer_transactions t JOIN customers cu ON cu.id = t.customer_id ${where}`,
  )
    .bind(...binds)
    .first<{ cnt: number }>();
  const { results } = await c.env.DB.prepare(
    `SELECT t.*, cu.name AS customer_name, cu.customer_code, s.name AS source_name, s.code AS source_code,
       e.name AS owner_name,
       (SELECT COALESCE(SUM(CASE WHEN p.kind='PAYMENT' THEN p.amount ELSE -p.amount END), 0)
          FROM transaction_payments p WHERE p.transaction_id = t.id AND p.status = 'CONFIRMED') AS net_collected,
       (SELECT COALESCE(SUM(p.ads_pass_through), 0)
          FROM transaction_payments p WHERE p.transaction_id = t.id AND p.status = 'CONFIRMED') AS ads_pass_through,
       (SELECT COALESCE(SUM(x.amount), 0)
          FROM transaction_expenses x WHERE x.transaction_id = t.id AND x.status = 'APPROVED') AS approved_expenses
     FROM customer_transactions t
     JOIN customers cu ON cu.id = t.customer_id
     JOIN customer_sources s ON s.id = t.source_id
     LEFT JOIN employees e ON e.id = t.owner_employee_id
     ${where}
     ORDER BY t.created_at DESC LIMIT ? OFFSET ?`,
  )
    .bind(...binds, limit, offset)
    .all();
  return c.json({ data: results ?? [], total: total?.cnt ?? 0, page, limit });
});

bizCustomerRoutes.post('/transactions', async (c) => {
  const parsed = await parseJson(c, transactionSchema);
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;
  const db = c.env.DB;
  const customer = await db
    .prepare('SELECT id, source_id, owner_employee_id, platform FROM customers WHERE id = ?')
    .bind(b.customer_id)
    .first<{ id: string; source_id: string; owner_employee_id: string | null; platform: string | null }>();
  if (!customer || !canSeeEmployee(c, customer.owner_employee_id)) return jsonError('Không tìm thấy khách hàng', 404);
  const sourceId = b.source_id || customer.source_id;
  const srcErr = await assertSource(db, sourceId, true);
  if (srcErr) return jsonError(srcErr, 400);
  const owner = resolveOwner(c, b.owner_employee_id || customer.owner_employee_id || undefined);
  if (!owner.ok) return owner.res;

  const id = randomId();
  const code = b.transaction_code?.trim() || (await nextCode(db, 'HD', 'customer_transactions', 'transaction_code'));
  const ts = now();
  try {
    await db
      .prepare(
        `INSERT INTO customer_transactions (id, transaction_code, customer_id, source_id, owner_employee_id,
           transaction_type, platform, contract_value, signed_date, status, approval_status, note, attachment_url,
           created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'UNPAID', 'PENDING', ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        code,
        b.customer_id,
        sourceId,
        owner.id,
        b.transaction_type,
        b.platform ?? customer.platform ?? null,
        b.contract_value,
        b.signed_date ?? null,
        b.note ?? null,
        b.attachment_url || null,
        c.get('user').id,
        ts,
        ts,
      )
      .run();
  } catch (e) {
    if (String(e).includes('UNIQUE')) return jsonError('Mã hợp đồng/giao dịch đã tồn tại (chống trùng lặp)', 409);
    throw e;
  }
  await bizAudit(c, 'CREATE_TRANSACTION', 'transaction', id, { after: { ...b, transaction_code: code, source_id: sourceId, owner_employee_id: owner.id } });
  return c.json({ data: await db.prepare('SELECT * FROM customer_transactions WHERE id = ?').bind(id).first() }, 201);
});

bizCustomerRoutes.put('/transactions/:id', async (c) => {
  const id = (c.req.param('id') ?? '');
  const db = c.env.DB;
  const before = await db.prepare('SELECT * FROM customer_transactions WHERE id = ?').bind(id).first<{
    owner_employee_id: string | null;
    source_id: string;
    transaction_type: string;
    approval_status: string;
    status: string;
    customer_id: string;
  }>();
  if (!before || !canSeeEmployee(c, before.owner_employee_id)) return jsonError('Không tìm thấy giao dịch', 404);
  const parsed = await parseJson(c, transactionSchema.omit({ customer_id: true, transaction_code: true }));
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;
  const role = c.get('biz').role;

  const sourceId = b.source_id || before.source_id;
  const owner = resolveOwner(c, b.owner_employee_id || before.owner_employee_id || undefined);
  if (!owner.ok) return owner.res;
  const affectsCommission =
    sourceId !== before.source_id ||
    owner.id !== before.owner_employee_id ||
    b.transaction_type !== before.transaction_type;

  if (affectsCommission) {
    if (role === 'STAFF' && before.approval_status === 'APPROVED') {
      return jsonError('Giao dịch đã được duyệt — chỉ Admin/Leader được đổi nguồn, loại giao dịch hoặc người phụ trách', 403);
    }
    const locked = await lockedPeriodsOfTransaction(db, id, before.owner_employee_id);
    if (locked.length) return jsonError(`${FROZEN_MSG} (kỳ: ${locked.join(', ')})`, 409);
    if (sourceId !== before.source_id) {
      const srcErr = await assertSource(db, sourceId, true);
      if (srcErr) return jsonError(srcErr, 400);
    }
  }

  // Đổi nguồn / người nhận hoa hồng → cần duyệt lại nguồn (trừ Admin)
  const resetApproval = affectsCommission && role !== 'ADMIN' && before.approval_status === 'APPROVED';
  await db
    .prepare(
      `UPDATE customer_transactions SET source_id = ?, owner_employee_id = ?, transaction_type = ?, platform = ?,
         contract_value = ?, signed_date = ?, note = ?, attachment_url = ?,
         approval_status = CASE WHEN ? THEN 'PENDING' ELSE approval_status END, updated_at = ? WHERE id = ?`,
    )
    .bind(
      sourceId,
      owner.id,
      b.transaction_type,
      b.platform ?? null,
      b.contract_value,
      b.signed_date ?? null,
      b.note ?? null,
      b.attachment_url || null,
      resetApproval ? 1 : 0,
      now(),
      id,
    )
    .run();
  if (affectsCommission) await staleAllPeriods(db, id, before.owner_employee_id, owner.id);
  await bizAudit(c, 'UPDATE_TRANSACTION', 'transaction', id, { before, after: b });
  return c.json({ data: await db.prepare('SELECT * FROM customer_transactions WHERE id = ?').bind(id).first() });
});

/** Bước 2: Admin / Leader xác nhận nguồn khách hàng của giao dịch. */
bizCustomerRoutes.post('/transactions/:id/:action{approve|reject}', requireBiz('ADMIN', 'LEADER'), async (c) => {
  const id = (c.req.param('id') ?? '');
  const action = (c.req.param('action') ?? '');
  const db = c.env.DB;
  const biz = c.get('biz');
  const t = await db.prepare('SELECT * FROM customer_transactions WHERE id = ?').bind(id).first<{
    owner_employee_id: string | null;
    approval_status: string;
  }>();
  if (!t || !canSeeEmployee(c, t.owner_employee_id)) return jsonError('Không tìm thấy giao dịch', 404);
  if (biz.role === 'LEADER' && t.owner_employee_id === biz.employeeId) {
    return jsonError('Leader không được tự xác nhận nguồn cho giao dịch của chính mình', 403);
  }
  const locked = await lockedPeriodsOfTransaction(db, id, t.owner_employee_id);
  if (locked.length) return jsonError(`${FROZEN_MSG} (kỳ: ${locked.join(', ')})`, 409);
  const status = action === 'approve' ? 'APPROVED' : 'REJECTED';
  const ts = now();
  await db
    .prepare('UPDATE customer_transactions SET approval_status = ?, approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?')
    .bind(status, c.get('user').id, ts, ts, id)
    .run();
  await staleAllPeriods(db, id, t.owner_employee_id);
  await bizAudit(c, action === 'approve' ? 'APPROVE_SOURCE' : 'REJECT_SOURCE', 'transaction', id, {
    before: { approval_status: t.approval_status },
    after: { approval_status: status },
  });
  return c.json({ data: await db.prepare('SELECT * FROM customer_transactions WHERE id = ?').bind(id).first() });
});

bizCustomerRoutes.post('/transactions/:id/cancel', requireBiz('ADMIN', 'ACCOUNTANT'), async (c) => {
  const id = (c.req.param('id') ?? '');
  const db = c.env.DB;
  const t = await db.prepare('SELECT * FROM customer_transactions WHERE id = ?').bind(id).first<{ owner_employee_id: string | null; status: string }>();
  if (!t) return jsonError('Không tìm thấy giao dịch', 404);
  if (t.status === 'CANCELLED') return jsonError('Giao dịch đã hủy', 409);
  const locked = await lockedPeriodsOfTransaction(db, id, t.owner_employee_id);
  if (locked.length) return jsonError(`${FROZEN_MSG} (kỳ: ${locked.join(', ')})`, 409);
  await db.prepare("UPDATE customer_transactions SET status = 'CANCELLED', updated_at = ? WHERE id = ?").bind(now(), id).run();
  await staleAllPeriods(db, id, t.owner_employee_id);
  await bizAudit(c, 'CANCEL_TRANSACTION', 'transaction', id, { before: { status: t.status }, after: { status: 'CANCELLED' } });
  return c.json({ ok: true });
});
