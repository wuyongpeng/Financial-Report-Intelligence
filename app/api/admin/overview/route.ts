import { apiError } from '@/lib/api';
import { shanghaiDate } from '@/lib/app-account';
import { readGatewayModels } from '@/lib/ai-gateway';
import { requireAdmin } from '@/lib/auth';
import { ensureBackendSchema } from '@/lib/backend-schema';
import { getDb } from '@/lib/db';
import { GET as listModels } from '../models/route';

export const dynamic = 'force-dynamic';

type Totals = { calls: number | string; credits: number | string; users: number | string };
type DayRow = { day: string; calls: number | string; credits: number | string };
type TopUser = { username: string | null; credits: number | string };
type LoginCount = { ok: number | string; failed: number | string };
type LoginRow = { username_key: string; event: string; success: boolean; created_at: Date | string };

const shanghaiStart = (daysAgo: number) => {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  return new Date(`${shanghaiDate(date)}T00:00:00+08:00`);
};

/** Numbers for the admin overview: today's use, a seven-day trend and recent sign-ins. */
export async function GET(request: Request) {
  const denied = requireAdmin(request);
  if (denied) return denied;
  try {
    await ensureBackendSchema();
    const db = getDb();
    const today = shanghaiStart(0);
    const [gateway, totals, days, topUsers, loginCount, recentLogins, userCount, models] = await Promise.all([
      readGatewayModels(),
      db<Totals[]>`
        SELECT COUNT(*)::int AS calls, COALESCE(SUM(credits), 0) AS credits,
          COUNT(DISTINCT username_key)::int AS users
        FROM ai_call_logs WHERE created_at >= ${today}
      `,
      db<DayRow[]>`
        SELECT to_char(created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS day,
          COUNT(*)::int AS calls, COALESCE(SUM(credits), 0) AS credits
        FROM ai_call_logs WHERE created_at >= ${shanghaiStart(6)}
        GROUP BY 1 ORDER BY 1
      `,
      db<TopUser[]>`
        SELECT u.username, COALESCE(SUM(l.credits), 0) AS credits
        FROM ai_call_logs l LEFT JOIN app_users u ON u.username_key = l.username_key
        WHERE l.created_at >= ${today}
        GROUP BY u.username ORDER BY 2 DESC LIMIT 5
      `,
      db<LoginCount[]>`
        SELECT COUNT(*) FILTER (WHERE success)::int AS ok, COUNT(*) FILTER (WHERE NOT success)::int AS failed
        FROM auth_events
        WHERE event IN ('login', 'admin_login', 'github_login') AND created_at >= ${today}
      `,
      db<LoginRow[]>`
        SELECT username_key, event, success, created_at FROM auth_events ORDER BY created_at DESC LIMIT 10
      `,
      db<Array<{ count: number }>>`SELECT COUNT(*)::int AS count FROM app_users`,
      listModels(request),
    ]);
    const modelList = await models.json() as { items?: Array<{ model: string; calls: number; credits: number }> };
    const number = (value: number | string) => Number(value);
    return Response.json({
      gateway: { reachable: gateway.reachable, authorized: gateway.authorized },
      today: {
        calls: number(totals[0]?.calls ?? 0),
        credits: number(totals[0]?.credits ?? 0),
        activeUsers: number(totals[0]?.users ?? 0),
        logins: number(loginCount[0]?.ok ?? 0),
        failedLogins: number(loginCount[0]?.failed ?? 0),
        users: number(userCount[0]?.count ?? 0),
      },
      models: modelList.items ?? [],
      days: days.map((row) => ({ day: row.day, calls: number(row.calls), credits: number(row.credits) })),
      topUsers: topUsers.map((row) => ({ username: row.username ?? row.username, credits: number(row.credits) })),
      recentLogins: recentLogins.map((row) => ({
        username: row.username_key,
        event: row.event,
        success: row.success,
        createdAt: new Date(row.created_at).toISOString(),
      })),
    }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiError(error);
  }
}
