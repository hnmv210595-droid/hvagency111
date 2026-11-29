import { Hono } from 'hono';
import { z } from 'zod';
import { isValidPeriod } from '../../../shared/biz';
import { jsonError } from '../../lib/audit';
import { randomId } from '../../lib/crypto';
import {
  bizAudit,
  canSeeEmployee,
  now,
  pageParams,
  parseJson,
  queryPeriod,
  requireBiz,
  scopeClause,
  type BizApp,
  type BizCtx,
} from '../../lib/biz/context';
import { computeCommission, employeesForPeriod, recalcAndSave } from '../../lib/biz/engine';

export const bizCommissionRoutes = new Hono<BizApp>();

const periodBody = z.object({ period: z.string().refine(isValidPeriod, 'Kỳ phải dạng YYYY-MM') });

async function payrollLocked(db: D1Database, employeeId: string, period: string) {
  const row = await db
    .prepare(`SELECT status FROM payrolls WHERE employee_id = ? AND year = ? AND month = ?`)
    .bind(employeeId, Number(period.slice(0, 4)), Number(period.slice(5, 7)))
    .first<{ status: string }>();
  return row?.status === 'LOCKED';
}

/** Bước 4–6: hệ thống tính doanh thu đủ điều kiện, bậc, hoa hồng, KPI. Chạy lại không tạo trùng. */
bizCommissionRoutes.post('/commissions/calculate', requireBiz('ADMIN', 'ACCOUNTANT'), async (c) => {
  const parsed = await parseJson(c, periodBody.extend({ employee_ids: z.array(z.string()).optional() }));
  if (!parsed.ok) return parsed.res;
  const { period, employee_ids } = parsed.data;
  const ids = employee_ids?.length ? employee_ids : await employeesForPeriod(c.env.DB, period);
  const summary = { calculated: 0, skipped: [] as Array<{ employee_id: string; status: string }> };
  for (const id of ids) {
    const r = await recalcAndSave(c.env.DB, id, period);
    if (r.saved) summary.calculated++;
    else summary.skipped.push({ employee_id: id, status: r.reason ?? '' });
  }
  await bizAudit(c, 'CALCULATE_COMMISSION', 'commission_period', period, { period, ...summary });
  return c.json({ data: summary });
});

bizCommissionRoutes.get('/commissions', async (c) => {
  const { page, limit, offset } = pageParams(c, 200, 1000);
  const clauses: string[] = [];
  const binds: unknown[] = [];
  scopeClause(c, 'm.employee_id', clauses, binds);
  const period = c.req.query('period');
  if (period) {
    clauses.push('m.period = ?');
    binds.push(period);
  }
  for (const [param, col] of [
    ['status', 'm.status'],
    ['employee_id', 'm.employee_id'],
    ['income_type', 'e.income_type'],
    ['department', 'e.department'],
  ] as const) {
    const v = c.req.query(param);
    if (v) {
      clauses.push(`${col} = ?`);
      binds.push(v);
    }
  }
  const from = c.req.query('from');
  const to = c.req.query('to');
  if (from && isValidPeriod(from)) {
    clauses.push('m.period >= ?');
    binds.push(from);
  }
  if (to && isValidPeriod(to)) {
    clauses.push('m.period <= ?');
    binds.push(to);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const total = await c.env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM monthly_commissions m JOIN employees e ON e.id = m.employee_id ${where}`,
  )
    .bind(...binds)
    .first<{ cnt: number }>();
  const { results } = await c.env.DB.prepare(
    `SELECT m.*, e.name AS employee_name, e.employee_code, e.department, e.income_type,
            cp.paid_date, cp.reference AS payment_reference
     FROM monthly_commissions m
     JOIN employees e ON e.id = m.employee_id
     LEFT JOIN commission_payments cp ON cp.monthly_commission_id = m.id
     ${where}
     ORDER BY m.period DESC, m.eligible_revenue DESC LIMIT ? OFFSET ?`,
  )
    .bind(...binds, limit, offset)
    .all();
  return c.json({ data: results ?? [], total: total?.cnt ?? 0, page, limit });
});

/** Live (not persisted) preview — hoa hồng tạm tính, có thể thay đổi trước khi chốt kỳ. */
bizCommissionRoutes.get('/commissions/preview', async (c) => {
  const period = queryPeriod(c);
  if (!period) return jsonError('Kỳ không hợp lệ', 400);
  const employeeId = c.req.query('employee_id') || c.get('biz').employeeId;
  if (!employeeId || !canSeeEmployee(c, employeeId)) return jsonError('Forbidden', 403);
  const computed = await computeCommission(c.env.DB, employeeId, period);
  return c.json({
    data: {
      period,
      employee_id: employeeId,
      policy: { id: computed.policy.row.id, version: computed.policy.row.version, name: computed.policy.row.name },
      ...computed.result,
    },
  });
});

bizCommissionRoutes.get('/commissions/:id', async (c) => {
  const id = (c.req.param('id') ?? '');
  const m = await c.env.DB.prepare(
    `SELECT m.*, e.name AS employee_name, e.employee_code, e.income_type, p.name AS policy_name
     FROM monthly_commissions m JOIN employees e ON e.id = m.employee_id
     LEFT JOIN commission_policies p ON p.id = m.policy_id WHERE m.id = ?`,
  )
    .bind(id)
    .first<{ employee_id: string }>();
  if (!m || !canSeeEmployee(c, m.employee_id)) return jsonError('Không tìm thấy', 404);
  const [details, adjustments, payment] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT * FROM commission_details WHERE monthly_commission_id = ? ORDER BY eligible_revenue DESC').bind(id),
    c.env.DB.prepare('SELECT * FROM commission_adjustments WHERE monthly_commission_id = ? ORDER BY created_at DESC').bind(id),
    c.env.DB.prepare('SELECT * FROM commission_payments WHERE monthly_commission_id = ?').bind(id),
  ]);
  return c.json({
    data: {
      ...m,
      details: details!.results ?? [],
      adjustments: adjustments!.results ?? [],
      payment: (payment!.results ?? [])[0] ?? null,
    },
  });
});

async function transition(
  c: BizCtx,
  id: string,
  from: string[],
  to: string,
  extra: string,
  extraBinds: unknown[],
  action: string,
) {
  const db = c.env.DB;
  const m = await db.prepare('SELECT * FROM monthly_commissions WHERE id = ?').bind(id).first<{
    status: string;
    is_stale: number;
    employee_id: string;
  }>();
  if (!m) return jsonError('Không tìm thấy', 404);
  if (!from.includes(m.status)) return jsonError(`Không thể chuyển từ trạng thái ${m.status}`, 409);
  if (m.is_stale && to !== 'DRAFT') return jsonError('Dữ liệu đã thay đổi sau lần tính gần nhất — hãy tính lại hoa hồng trước.', 409);
  const res = await db
    .prepare(`UPDATE monthly_commissions SET status = ?, ${extra} updated_at = ? WHERE id = ? AND status = ?`)
    .bind(to, ...extraBinds, now(), id, m.status)
    .run();
  if (!res.meta.changes) return jsonError('Trạng thái vừa thay đổi, tải lại trang', 409);
  await bizAudit(c, action, 'monthly_commission', id, { before: { status: m.status }, after: { status: to } });
  return c.json({ data: await db.prepare('SELECT * FROM monthly_commissions WHERE id = ?').bind(id).first() });
}

bizCommissionRoutes.post('/commissions/:id/submit', requireBiz('ADMIN', 'ACCOUNTANT'), (c) =>
  transition(c, (c.req.param('id') ?? ''), ['DRAFT'], 'PENDING_APPROVAL', 'submitted_by = ?, submitted_at = ?,', [c.get('user').id, now()], 'SUBMIT_COMMISSION'),
);
bizCommissionRoutes.post('/commissions/:id/approve', requireBiz('ADMIN'), (c) =>
  transition(c, (c.req.param('id') ?? ''), ['DRAFT', 'PENDING_APPROVAL'], 'APPROVED', 'approved_by = ?, approved_at = ?,', [c.get('user').id, now()], 'APPROVE_COMMISSION'),
);
bizCommissionRoutes.post('/commissions/:id/reopen', requireBiz('ADMIN'), (c) =>
  transition(c, (c.req.param('id') ?? ''), ['PENDING_APPROVAL', 'APPROVED'], 'DRAFT', 'approved_by = NULL, approved_at = NULL,', [], 'REOPEN_COMMISSION'),
);

/** Duyệt hàng loạt các dòng đang chờ duyệt của kỳ. */
bizCommissionRoutes.post('/commissions/approve-period', requireBiz('ADMIN'), async (c) => {
  const parsed = await parseJson(c, periodBody);
  if (!parsed.ok) return parsed.res;
  const ts = now();
  const res = await c.env.DB.prepare(
    `UPDATE monthly_commissions SET status = 'APPROVED', approved_by = ?, approved_at = ?, updated_at = ?
     WHERE period = ? AND status IN ('DRAFT','PENDING_APPROVAL') AND is_stale = 0`,
  )
    .bind(c.get('user').id, ts, ts, parsed.data.period)
    .run();
  await bizAudit(c, 'APPROVE_COMMISSION_PERIOD', 'commission_period', parsed.data.period, { count: res.meta.changes });
  return c.json({ data: { approved: res.meta.changes } });
});

/** Bước 8: chốt bảng hoa hồng cuối tháng. Chỉ các dòng ĐÃ DUYỆT được chốt. */
bizCommissionRoutes.post('/commissions/lock', requireBiz('ADMIN'), async (c) => {
  const parsed = await parseJson(c, periodBody);
  if (!parsed.ok) return parsed.res;
  const { period } = parsed.data;
  const db = c.env.DB;
  const pending = await db
    .prepare(`SELECT COUNT(*) AS cnt FROM monthly_commissions WHERE period = ? AND status IN ('DRAFT','PENDING_APPROVAL')`)
    .bind(period)
    .first<{ cnt: number }>();
  const { results } = await db
    .prepare(`SELECT id, employee_id FROM monthly_commissions WHERE period = ? AND status = 'APPROVED' AND is_stale = 0`)
    .bind(period)
    .all<{ id: string; employee_id: string }>();
  const rows = results ?? [];
  if (!rows.length) return jsonError('Không có dòng hoa hồng nào ở trạng thái "Đã duyệt" để chốt', 409);
  const ts = now();
  const userId = c.get('user').id;
  const stmts: D1PreparedStatement[] = [];
  for (const r of rows) {
    stmts.push(
      db
        .prepare(`UPDATE monthly_commissions SET status = 'LOCKED', locked_by = ?, locked_at = ?, updated_at = ? WHERE id = ? AND status = 'APPROVED'`)
        .bind(userId, ts, ts, r.id),
    );
    // Đánh dấu khoản chi Ads đã khấu trừ để không bị khấu trừ lần 2
    const computed = await computeCommission(db, r.employee_id, period, r.id);
    for (const adsId of computed.adsExpenseIds) {
      stmts.push(
        db
          .prepare('UPDATE ads_expenses SET deducted_in_commission_id = ? WHERE id = ? AND deducted_in_commission_id IS NULL')
          .bind(r.id, adsId),
      );
    }
  }
  await db.batch(stmts);
  await bizAudit(c, 'LOCK_COMMISSION_PERIOD', 'commission_period', period, { locked: rows.length, not_approved: pending?.cnt ?? 0 });
  return c.json({ data: { locked: rows.length, not_approved: pending?.cnt ?? 0 } });
});

/** Bước 10: xác nhận đã thanh toán hoa hồng (kế toán/admin). */
bizCommissionRoutes.post('/commissions/:id/pay', requireBiz('ADMIN', 'ACCOUNTANT'), async (c) => {
  const id = (c.req.param('id') ?? '');
  const parsed = await parseJson(
    c,
    z.object({
      paid_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      method: z.string().max(60).nullable().optional(),
      reference: z.string().max(120).nullable().optional(),
      note: z.string().max(1000).nullable().optional(),
    }),
  );
  if (!parsed.ok) return parsed.res;
  const db = c.env.DB;
  const m = await db.prepare('SELECT * FROM monthly_commissions WHERE id = ?').bind(id).first<{
    status: string;
    employee_id: string;
    period: string;
    commission_amount: number;
    kpi_bonus: number;
  }>();
  if (!m) return jsonError('Không tìm thấy', 404);
  if (m.status !== 'LOCKED') return jsonError('Chỉ thanh toán được kỳ hoa hồng đã chốt', 409);
  const b = parsed.data;
  const ts = now();
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO commission_payments (id, monthly_commission_id, employee_id, period, amount, paid_date, method, reference, note, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(randomId(), id, m.employee_id, m.period, m.commission_amount + m.kpi_bonus, b.paid_date, b.method ?? null, b.reference ?? null, b.note ?? null, c.get('user').id, ts),
      db.prepare(`UPDATE monthly_commissions SET status = 'PAID', paid_at = ?, updated_at = ? WHERE id = ? AND status = 'LOCKED'`).bind(b.paid_date, ts, id),
    ]);
  } catch (e) {
    if (String(e).includes('UNIQUE')) return jsonError('Kỳ hoa hồng này đã được ghi nhận thanh toán', 409);
    throw e;
  }
  await bizAudit(c, 'PAY_COMMISSION', 'monthly_commission', id, { after: { ...b, amount: m.commission_amount + m.kpi_bonus } });
  return c.json({ data: await db.prepare('SELECT * FROM monthly_commissions WHERE id = ?').bind(id).first() });
});

// --------------------------------------------------------------------------
// Adjustments (phiếu điều chỉnh sau chốt kỳ)
// --------------------------------------------------------------------------
bizCommissionRoutes.get('/adjustments', async (c) => {
  const clauses: string[] = [];
  const binds: unknown[] = [];
  scopeClause(c, 'a.employee_id', clauses, binds);
  for (const [param, col] of [
    ['period', 'a.period'],
    ['status', 'a.status'],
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
    `SELECT a.*, e.name AS employee_name, e.employee_code, uc.username AS created_by_name, ua.username AS approved_by_name
     FROM commission_adjustments a JOIN employees e ON e.id = a.employee_id
     LEFT JOIN users uc ON uc.id = a.created_by LEFT JOIN users ua ON ua.id = a.approved_by
     ${where} ORDER BY a.created_at DESC LIMIT 500`,
  )
    .bind(...binds)
    .all();
  return c.json({ data: results ?? [] });
});

bizCommissionRoutes.post('/adjustments', requireBiz('ADMIN', 'ACCOUNTANT'), async (c) => {
  const parsed = await parseJson(
    c,
    z.object({
      employee_id: z.string().min(1),
      period: z.string().refine(isValidPeriod, 'Kỳ đối soát phải dạng YYYY-MM'),
      original_period: z.string().refine(isValidPeriod).nullable().optional(),
      amount: z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000).refine((n) => n !== 0, 'Số tiền phải khác 0'),
      reason: z.string().min(5, 'Lý do tối thiểu 5 ký tự').max(2000),
    }),
  );
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;
  const db = c.env.DB;
  const emp = await db.prepare('SELECT id FROM employees WHERE id = ?').bind(b.employee_id).first();
  if (!emp) return jsonError('Nhân sự không tồn tại', 400);
  if (await payrollLocked(db, b.employee_id, b.period)) {
    return jsonError('Bảng lương kỳ đối soát này đã khóa — chọn kỳ đối soát sau', 409);
  }
  let commissionId: string | null = null;
  if (b.original_period) {
    const m = await db
      .prepare('SELECT id FROM monthly_commissions WHERE employee_id = ? AND period = ?')
      .bind(b.employee_id, b.original_period)
      .first<{ id: string }>();
    commissionId = m?.id ?? null;
  }
  const id = randomId();
  const ts = now();
  await db
    .prepare(
      `INSERT INTO commission_adjustments (id, employee_id, period, original_period, monthly_commission_id, amount, reason, status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)`,
    )
    .bind(id, b.employee_id, b.period, b.original_period ?? null, commissionId, b.amount, b.reason, c.get('user').id, ts, ts)
    .run();
  await bizAudit(c, 'CREATE_ADJUSTMENT', 'commission_adjustment', id, { after: b });
  return c.json({ data: await db.prepare('SELECT * FROM commission_adjustments WHERE id = ?').bind(id).first() }, 201);
});

bizCommissionRoutes.post('/adjustments/:id/:action{approve|reject}', requireBiz('ADMIN'), async (c) => {
  const id = (c.req.param('id') ?? '');
  const action = (c.req.param('action') ?? '');
  const db = c.env.DB;
  const a = await db.prepare('SELECT * FROM commission_adjustments WHERE id = ?').bind(id).first<{
    status: string;
    employee_id: string;
    period: string;
  }>();
  if (!a) return jsonError('Không tìm thấy phiếu điều chỉnh', 404);
  if (a.status !== 'PENDING') return jsonError('Phiếu đã được xử lý', 409);
  if (await payrollLocked(db, a.employee_id, a.period)) return jsonError('Bảng lương kỳ đối soát đã khóa', 409);
  const status = action === 'approve' ? 'APPROVED' : 'REJECTED';
  const ts = now();
  await db
    .prepare('UPDATE commission_adjustments SET status = ?, approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?')
    .bind(status, c.get('user').id, ts, ts, id)
    .run();
  await bizAudit(c, action === 'approve' ? 'APPROVE_ADJUSTMENT' : 'REJECT_ADJUSTMENT', 'commission_adjustment', id, {
    before: { status: a.status },
    after: { status },
  });
  return c.json({ data: await db.prepare('SELECT * FROM commission_adjustments WHERE id = ?').bind(id).first() });
});

// --------------------------------------------------------------------------
// Payroll items: phụ cấp, thưởng khác, tạm ứng, khấu trừ
// --------------------------------------------------------------------------
bizCommissionRoutes.get('/payroll-items', async (c) => {
  const clauses: string[] = [];
  const binds: unknown[] = [];
  scopeClause(c, 'i.employee_id', clauses, binds);
  const period = c.req.query('period');
  if (period) {
    clauses.push('i.period = ?');
    binds.push(period);
  }
  const emp = c.req.query('employee_id');
  if (emp) {
    clauses.push('i.employee_id = ?');
    binds.push(emp);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const { results } = await c.env.DB.prepare(
    `SELECT i.*, e.name AS employee_name, e.employee_code FROM payroll_items i JOIN employees e ON e.id = i.employee_id
     ${where} ORDER BY i.period DESC, e.name ASC LIMIT 1000`,
  )
    .bind(...binds)
    .all();
  return c.json({ data: results ?? [] });
});

bizCommissionRoutes.post('/payroll-items', requireBiz('ADMIN', 'ACCOUNTANT'), async (c) => {
  const parsed = await parseJson(
    c,
    z.object({
      employee_id: z.string().min(1),
      period: z.string().refine(isValidPeriod, 'Kỳ phải dạng YYYY-MM'),
      item_type: z.enum(['ALLOWANCE', 'OTHER_BONUS', 'ADVANCE', 'DEDUCTION']),
      amount: z.number().int().min(1).max(1_000_000_000_000),
      note: z.string().max(1000).nullable().optional(),
    }),
  );
  if (!parsed.ok) return parsed.res;
  const b = parsed.data;
  const db = c.env.DB;
  if (!(await db.prepare('SELECT id FROM employees WHERE id = ?').bind(b.employee_id).first())) return jsonError('Nhân sự không tồn tại', 400);
  if (await payrollLocked(db, b.employee_id, b.period)) return jsonError('Bảng lương kỳ này đã khóa', 409);
  const id = randomId();
  const ts = now();
  await db
    .prepare(
      `INSERT INTO payroll_items (id, employee_id, period, item_type, amount, note, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, b.employee_id, b.period, b.item_type, b.amount, b.note ?? null, c.get('user').id, ts, ts)
    .run();
  await bizAudit(c, 'CREATE_PAYROLL_ITEM', 'payroll_item', id, { after: b });
  return c.json({ data: await db.prepare('SELECT * FROM payroll_items WHERE id = ?').bind(id).first() }, 201);
});

bizCommissionRoutes.delete('/payroll-items/:id', requireBiz('ADMIN', 'ACCOUNTANT'), async (c) => {
  const id = (c.req.param('id') ?? '');
  const db = c.env.DB;
  const it = await db.prepare('SELECT * FROM payroll_items WHERE id = ?').bind(id).first<{ employee_id: string; period: string }>();
  if (!it) return jsonError('Không tìm thấy', 404);
  if (await payrollLocked(db, it.employee_id, it.period)) return jsonError('Bảng lương kỳ này đã khóa', 409);
  await db.prepare('DELETE FROM payroll_items WHERE id = ?').bind(id).run();
  await bizAudit(c, 'DELETE_PAYROLL_ITEM', 'payroll_item', id, { before: it });
  return c.json({ ok: true });
});
