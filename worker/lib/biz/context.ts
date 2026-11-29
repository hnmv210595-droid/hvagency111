import type { Context, Next } from 'hono';
import type { z } from 'zod';
import type { Env, Variables } from '../../env';
import type { BizRole } from '../../../shared/biz';
import { isValidPeriod } from '../../../shared/biz';
import { jsonError, writeAuditLog } from '../audit';
import { nowInTimezone } from '../time';

export interface BizContext {
  role: BizRole;
  employeeId: string | null;
  employeeName: string | null;
  /** null = all employees; otherwise the list of employee ids the user may see. */
  scopeIds: string[] | null;
  teamIds: string[];
}

export type BizVariables = Variables & { biz: BizContext };
export type BizApp = { Bindings: Env; Variables: BizVariables };
export type BizCtx = Context<BizApp>;

/** Resolve module role. users.role = ADMIN → ADMIN; otherwise employees.biz_role. */
export async function bizMiddleware(c: BizCtx, next: Next) {
  const user = c.get('user');
  let role: BizRole = 'STAFF';
  let employeeName: string | null = null;
  if (user.role === 'ADMIN') role = 'ADMIN';

  if (user.employee_id) {
    const emp = await c.env.DB.prepare('SELECT id, name, biz_role FROM employees WHERE id = ?')
      .bind(user.employee_id)
      .first<{ id: string; name: string; biz_role: 'STAFF' | 'LEADER' | 'ACCOUNTANT' }>();
    employeeName = emp?.name ?? null;
    if (role !== 'ADMIN' && emp) role = emp.biz_role;
  }

  let teamIds: string[] = [];
  if (role === 'LEADER' && user.employee_id) {
    const { results } = await c.env.DB.prepare('SELECT id FROM employees WHERE leader_id = ?')
      .bind(user.employee_id)
      .all<{ id: string }>();
    teamIds = (results ?? []).map((r) => r.id);
  }

  let scopeIds: string[] | null = null;
  if (role === 'LEADER') scopeIds = [user.employee_id!, ...teamIds];
  else if (role === 'STAFF') scopeIds = user.employee_id ? [user.employee_id] : [];

  c.set('biz', { role, employeeId: user.employee_id, employeeName, scopeIds, teamIds });
  await next();
}

export function requireBiz(...roles: BizRole[]) {
  return async (c: BizCtx, next: Next) => {
    if (!roles.includes(c.get('biz').role)) {
      return jsonError('Bạn không có quyền thực hiện thao tác này', 403);
    }
    await next();
  };
}

export function canSeeEmployee(c: BizCtx, employeeId: string | null | undefined): boolean {
  const { scopeIds } = c.get('biz');
  if (scopeIds === null) return true;
  return employeeId != null && scopeIds.includes(employeeId);
}

/** Append an "employee in scope" SQL clause for `column`. */
export function scopeClause(
  c: BizCtx,
  column: string,
  clauses: string[],
  binds: unknown[],
): void {
  const { scopeIds } = c.get('biz');
  if (scopeIds === null) return;
  if (scopeIds.length === 0) {
    clauses.push('1 = 0');
    return;
  }
  clauses.push(`${column} IN (${scopeIds.map(() => '?').join(',')})`);
  binds.push(...scopeIds);
}

export async function parseJson<T extends z.ZodType>(
  c: BizCtx,
  schema: T,
): Promise<{ ok: true; data: z.infer<T> } | { ok: false; res: Response }> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return { ok: false, res: jsonError('Dữ liệu gửi lên không phải JSON hợp lệ', 400) };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const msg = first ? `${first.path.join('.') || 'input'}: ${first.message}` : 'Dữ liệu không hợp lệ';
    return { ok: false, res: jsonError(`Dữ liệu không hợp lệ (${msg})`, 400, parsed.error.issues) };
  }
  return { ok: true, data: parsed.data };
}

export function now(): string {
  return nowInTimezone();
}

export function currentPeriod(): string {
  return nowInTimezone().slice(0, 7);
}

export function queryPeriod(c: BizCtx, key = 'period'): string | null {
  const p = c.req.query(key);
  if (!p) return currentPeriod();
  return isValidPeriod(p) ? p : null;
}

export async function bizAudit(
  c: BizCtx,
  action: string,
  targetType: string,
  targetId: string,
  metadata?: { before?: unknown; after?: unknown; [k: string]: unknown },
) {
  await writeAuditLog(c.env.DB, {
    userId: c.get('user').id,
    action: `BIZ_${action}` as `BIZ_${string}`,
    targetType,
    targetId,
    ip: c.get('clientIp'),
    metadata,
  });
}

export function pageParams(c: BizCtx, defLimit = 50, maxLimit = 500) {
  const page = Math.max(1, Number(c.req.query('page') ?? 1) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Number(c.req.query('limit') ?? defLimit) || defLimit));
  return { page, limit, offset: (page - 1) * limit };
}

/** Commission rows for (employee, period) that are frozen (no direct edits allowed). */
export async function isCommissionFrozen(
  db: D1Database,
  employeeId: string | null,
  period: string,
): Promise<boolean> {
  if (!employeeId) return false;
  const row = await db
    .prepare(
      `SELECT status FROM monthly_commissions WHERE employee_id = ? AND period = ? AND status IN ('LOCKED','PAID')`,
    )
    .bind(employeeId, period)
    .first();
  return Boolean(row);
}

/** Data changed for an open period → approved/pending commission must be recalculated. */
export async function markCommissionStale(db: D1Database, employeeId: string | null, period: string) {
  if (!employeeId) return;
  await db
    .prepare(
      `UPDATE monthly_commissions
       SET is_stale = 1,
           status = CASE WHEN status IN ('PENDING_APPROVAL','APPROVED') THEN 'DRAFT' ELSE status END,
           approved_by = CASE WHEN status IN ('PENDING_APPROVAL','APPROVED') THEN NULL ELSE approved_by END,
           approved_at = CASE WHEN status IN ('PENDING_APPROVAL','APPROVED') THEN NULL ELSE approved_at END,
           updated_at = ?
       WHERE employee_id = ? AND period = ? AND status IN ('DRAFT','PENDING_APPROVAL','APPROVED')`,
    )
    .bind(nowInTimezone(), employeeId, period)
    .run();
}

export const FROZEN_MSG =
  'Kỳ hoa hồng này đã chốt. Không được sửa trực tiếp — hãy tạo phiếu điều chỉnh tại mục Đối soát & Thanh toán.';
