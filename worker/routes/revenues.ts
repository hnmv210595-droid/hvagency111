import { Hono } from 'hono';
import { z } from 'zod';
import type { Env, Variables } from '../env';
import { writeAuditLog, jsonError } from '../lib/audit';
import { randomId } from '../lib/crypto';
import { nowInTimezone, parseYearMonth } from '../lib/time';
import { authMiddleware, requireRole } from '../middleware/auth';
import { setSetting } from '../lib/settings';
import { loadCommissionPolicy } from '../lib/commission';
import {
  CUSTOMER_SOURCES,
  calculateTieredCommission,
  grossBySourceFromRevenue,
  type SalesType,
} from '../../shared/CommissionTierService';
import {
  AUTOPAY_KEY_SETTING,
  AUTOPAY_URL_SETTING,
  AutopaySyncError,
  autopayConfig,
  syncAutopayRevenue,
} from '../lib/autopay';

export const revenueRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

revenueRoutes.use('*', authMiddleware);

revenueRoutes.get('/', async (c) => {
  const user = c.get('user');
  if (user.role === 'EMPLOYEE') {
    return jsonError('Forbidden', 403);
  }
  const employeeId = c.req.query('employee_id');
  const year = c.req.query('year');
  const month = c.req.query('month');
  const page = Math.max(1, Number(c.req.query('page') ?? 1));
  const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? 20)));
  const offset = (page - 1) * limit;

  const clauses: string[] = [];
  const binds: unknown[] = [];

  if (employeeId) {
    clauses.push('r.employee_id = ?');
    binds.push(employeeId);
  }

  if (year) {
    clauses.push('r.year = ?');
    binds.push(Number(year));
  }
  if (month) {
    clauses.push('r.month = ?');
    binds.push(Number(month));
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const totalRow = await c.env.DB.prepare(`SELECT COUNT(*) AS cnt FROM revenues r ${where}`)
    .bind(...binds)
    .first<{ cnt: number }>();

  const { results } = await c.env.DB.prepare(
    `SELECT r.*, e.name AS employee_name, e.employee_code, e.commission_rate, e.sales_type
     FROM revenues r
     JOIN employees e ON e.id = r.employee_id
     ${where}
     ORDER BY r.year DESC, r.month DESC
     LIMIT ? OFFSET ?`,
  )
    .bind(...binds, limit, offset)
    .all();

  // Hoa hồng ước tính: % cố định (NONE) hoặc % theo mốc + KPI (OFFLINE/CTV), giống bảng lương.
  const policy = await loadCommissionPolicy(c.env.DB);
  const data = (results ?? []).map((raw) => {
    const r = raw as Record<string, unknown> & { amount: number; commission_rate: number; sales_type?: string };
    const salesType = (r.sales_type ?? 'NONE') as SalesType;
    if (salesType === 'NONE') {
      return { ...r, commission_estimate: Math.round((r.amount * (r.commission_rate ?? 0)) / 100), effective_rate: r.commission_rate, kpi_bonus: 0 };
    }
    const t = calculateTieredCommission(
      { salesType, revenue: r.amount, grossBySource: grossBySourceFromRevenue(r as Parameters<typeof grossBySourceFromRevenue>[0]) },
      policy,
    );
    return {
      ...r,
      commission_estimate: t.commission,
      effective_rate: t.effectiveRate,
      kpi_bonus: t.kpiBonus,
      tier: t.tier + 1,
      breakdown: t.breakdown,
      has_unknown_source: t.hasUnknownSource,
    };
  });

  return c.json({ data, total: totalRow?.cnt ?? 0, page, limit });
});

/**
 * `amount` gửi lên là phần doanh thu nhập tay; `cost` là chi phí (ads...) trong tháng.
 * Doanh thu tính hoa hồng = MAX(0, nhập tay + phí dịch vụ AutoPay − chi phí).
 */
const revenueSchema = z.object({
  employee_id: z.string().min(1),
  year: z.number().int().min(2000).max(2100),
  month: z.number().int().min(1).max(12),
  amount: z.number().min(0),
  cost: z.number().min(0).default(0),
  /** Nguồn của phần doanh thu nhập tay (dùng cho CTV). */
  manual_source: z.enum(CUSTOMER_SOURCES).nullable().optional(),
  cost_note: z.string().max(500).nullable().optional(),
  note: z.string().max(500).nullable().optional(),
});

revenueRoutes.post('/', requireRole('ADMIN'), async (c) => {
  let body: z.infer<typeof revenueSchema>;
  try {
    body = revenueSchema.parse(await c.req.json());
  } catch (e) {
    return jsonError('Invalid input', 400, e);
  }

  parseYearMonth(body.year, body.month);
  const now = nowInTimezone();
  const id = randomId();

  try {
    await c.env.DB.prepare(
      `INSERT INTO revenues (id, employee_id, year, month, amount, manual_amount, cost_amount, cost_note, note, created_at, updated_at, manual_source)
       VALUES (?, ?, ?, ?, MAX(0, ? - ?), ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(employee_id, year, month) DO UPDATE SET
         manual_amount = excluded.manual_amount,
         manual_source = excluded.manual_source,
         cost_amount = excluded.cost_amount,
         cost_note = excluded.cost_note,
         amount = MAX(0, excluded.manual_amount + revenues.autopay_amount - excluded.cost_amount),
         note = excluded.note,
         updated_at = excluded.updated_at`,
    )
      .bind(
        id,
        body.employee_id,
        body.year,
        body.month,
        body.amount,
        body.cost,
        body.amount,
        body.cost,
        body.cost_note ?? null,
        body.note ?? null,
        now,
        now,
        body.manual_source ?? null,
      )
      .run();
  } catch (e) {
    return jsonError('Failed to save revenue', 400, String(e));
  }

  const row = await c.env.DB.prepare(
    'SELECT * FROM revenues WHERE employee_id = ? AND year = ? AND month = ?',
  )
    .bind(body.employee_id, body.year, body.month)
    .first<{ id: string }>();

  await writeAuditLog(c.env.DB, {
    userId: c.get('user').id,
    action: 'UPDATE_REVENUE',
    targetType: 'revenue',
    targetId: row?.id ?? id,
    ip: c.get('clientIp'),
    metadata: body,
  });

  return c.json({ data: row }, 201);
});

/** Kết nối TwoDigital AutoPay: trạng thái (không bao giờ trả khóa). */
revenueRoutes.get('/autopay', requireRole('ADMIN'), async (c) => {
  const { key, url, metric } = await autopayConfig(c.env.DB);
  const last = await c.env.DB.prepare('SELECT MAX(autopay_synced_at) AS at FROM revenues').first<{ at: string | null }>();
  return c.json({ data: { configured: Boolean(key), url, metric, last_synced_at: last?.at ?? null } });
});

revenueRoutes.put('/autopay', requireRole('ADMIN'), async (c) => {
  const schema = z.object({
    key: z.string().trim().regex(/^tdhr_[A-Za-z0-9_-]{20,100}$/).optional(),
    url: z.string().trim().url().startsWith('https://').max(200).optional(),
  });
  let body: z.infer<typeof schema>;
  try {
    body = schema.parse(await c.req.json());
  } catch (e) {
    return jsonError('Khóa kết nối không đúng định dạng (bắt đầu bằng tdhr_)', 400, e);
  }
  const userId = c.get('user').id;
  if (body.key) await setSetting(c.env.DB, AUTOPAY_KEY_SETTING, body.key, userId);
  if (body.url) await setSetting(c.env.DB, AUTOPAY_URL_SETTING, body.url.replace(/\/+$/, ''), userId);
  await writeAuditLog(c.env.DB, {
    userId,
    action: 'UPDATE_SETTINGS',
    targetType: 'settings',
    targetId: 'autopay',
    ip: c.get('clientIp'),
    metadata: { key_changed: Boolean(body.key), url: body.url },
  });
  return c.json({ ok: true });
});

/** Đồng bộ doanh thu tháng từ AutoPay (cũng chạy tự động mỗi giờ). */
revenueRoutes.post('/sync-autopay', requireRole('ADMIN'), async (c) => {
  let period: { year: number; month: number };
  try {
    const raw = (await c.req.json().catch(() => ({}))) as { year?: number; month?: number };
    period = parseYearMonth(raw.year, raw.month);
  } catch (e) {
    return jsonError('Invalid input', 400, String(e));
  }
  try {
    const result = await syncAutopayRevenue(c.env, period.year, period.month);
    await writeAuditLog(c.env.DB, {
      userId: c.get('user').id,
      action: 'SYNC_AUTOPAY_REVENUE',
      targetType: 'revenue',
      targetId: `${period.year}-${period.month}`,
      ip: c.get('clientIp'),
      metadata: result,
    });
    return c.json({ data: result });
  } catch (e) {
    if (e instanceof AutopaySyncError) return jsonError(e.message, 400);
    throw e;
  }
});

// Đặt sau /autopay để PUT /autopay không bị bắt nhầm vào /:id.
revenueRoutes.put('/:id', requireRole('ADMIN'), async (c) => {
  const id = c.req.param('id');
  const schema = z.object({
    amount: z.number().min(0),
    cost: z.number().min(0).optional(),
    cost_note: z.string().max(500).nullable().optional(),
    note: z.string().max(500).nullable().optional(),
  });
  let body: z.infer<typeof schema>;
  try {
    body = schema.parse(await c.req.json());
  } catch (e) {
    return jsonError('Invalid input', 400, e);
  }

  const existing = await c.env.DB.prepare('SELECT id FROM revenues WHERE id = ?')
    .bind(id)
    .first();
  if (!existing) return jsonError('Not found', 404);

  await c.env.DB.prepare(
    `UPDATE revenues SET
       manual_amount = ?1,
       cost_amount = COALESCE(?2, cost_amount),
       cost_note = CASE WHEN ?2 IS NULL THEN cost_note ELSE ?3 END,
       amount = MAX(0, ?1 + autopay_amount - COALESCE(?2, cost_amount)),
       note = ?4,
       updated_at = ?5
     WHERE id = ?6`,
  )
    .bind(body.amount, body.cost ?? null, body.cost_note ?? null, body.note ?? null, nowInTimezone(), id)
    .run();

  await writeAuditLog(c.env.DB, {
    userId: c.get('user').id,
    action: 'UPDATE_REVENUE',
    targetType: 'revenue',
    targetId: id,
    ip: c.get('clientIp'),
    metadata: body,
  });

  const row = await c.env.DB.prepare('SELECT * FROM revenues WHERE id = ?').bind(id).first();
  return c.json({ data: row });
});
