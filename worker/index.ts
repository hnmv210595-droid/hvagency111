import app from './app';
import type { Env } from './env';
import { autopayConfig, syncAutopayRevenue } from './lib/autopay';
import { nowInTimezone } from './lib/time';
import { ensureAdminFromSecrets, type AdminBootstrapResult } from './lib/bootstrap-admin';

let adminBootstrap: Promise<AdminBootstrapResult> | null = null;

function bootstrapAdminOnce(env: Env): Promise<AdminBootstrapResult> {
  if (!adminBootstrap) {
    adminBootstrap = ensureAdminFromSecrets(env).catch((err) => {
      console.error('Admin bootstrap failed', err);
      adminBootstrap = null;
      return {
        created: false,
        updated: false,
        skipped: true,
        reason: 'BOOTSTRAP_ERROR',
      } satisfies AdminBootstrapResult;
    });
  }
  return adminBootstrap;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      const bootstrap = await bootstrapAdminOnce(env);
      // Attach bootstrap status for /api/health only (no secrets leaked)
      if (url.pathname === '/api/health') {
        let adminCount = 0;
        try {
          const row = await env.DB.prepare(
            `SELECT COUNT(*) AS cnt FROM users WHERE role = 'ADMIN' AND status = 'ACTIVE'`,
          ).first<{ cnt: number }>();
          adminCount = row?.cnt ?? 0;
        } catch (err) {
          console.error('Health admin count failed', err);
        }
        return Response.json({
          ok: true,
          service: 'HV-Agency Internal',
          timezone: env.TIMEZONE ?? 'Asia/Ho_Chi_Minh',
          admin_ready: adminCount > 0,
          admin_count: adminCount,
          has_admin_password_secret: Boolean(env.ADMIN_PASSWORD?.trim()),
          has_session_secret: Boolean(env.SESSION_SECRET?.trim()),
          has_db: Boolean(env.DB),
          bootstrap,
        });
      }
      return app.fetch(request, env, ctx);
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Not found', { status: 404 });
  },

  /** Mỗi giờ: đồng bộ doanh thu AutoPay tháng hiện tại; ngày 1–3 đồng bộ thêm tháng trước để chốt số. */
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const { key } = await autopayConfig(env.DB);
    if (!key || !env.AUTOPAY) return;
    const now = nowInTimezone();
    const year = Number(now.slice(0, 4));
    const month = Number(now.slice(5, 7));
    const day = Number(now.slice(8, 10));
    const periods = [{ year, month }];
    if (day <= 3) periods.push(month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 });
    ctx.waitUntil(
      (async () => {
        for (const p of periods) {
          try {
            await syncAutopayRevenue(env, p.year, p.month);
          } catch (err) {
            console.error('AutoPay sync failed', p, err);
          }
        }
      })(),
    );
  },
};
