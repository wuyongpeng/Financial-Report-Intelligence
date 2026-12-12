import { apiError } from '@/lib/api';
import { shanghaiDate } from '@/lib/app-account';
import { readGatewayModels } from '@/lib/ai-gateway';
import { requireAdmin } from '@/lib/auth';
import { ensureBackendSchema } from '@/lib/backend-schema';
import { getDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

type Totals = { calls: number | string; credits: number | string; users: number | string; prompt_tokens: number | string; completion_tokens: number | string };
type SeriesRow = { bucket: string; calls: number | string; credits: number | string; prompt_tokens: number | string; completion_tokens: number | string };
type ModelRow = { model: string; calls: number | string; credits: number | string; prompt_tokens: number | string; completion_tokens: number | string };
type TopUser = { username: string | null; credits: number | string };
type LoginCount = { ok: number | string; failed: number | string };
type LoginRow = { username_key: string; event: string; success: boolean; created_at: Date | string };

const RANGES = { today: 0, '7d': 6, '30d': 29 } as const;
export type DashboardRange = keyof typeof RANGES;

const shanghaiStart = (daysAgo: number) => {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  return new Date(`${shanghaiDate(date)}T00:00:00+08:00`);
};

/** Numbers for the admin overview and dashboard: totals, a trend, models and sign-ins. */
export async function GET(request: Request) {
  const denied = requireAdmin(request);
  if (denied) return denied;
  try {
    await ensureBackendSchema();
    const range = (RANGES as Record<string, number>)[new URL(request.url).searchParams.get('range') ?? ''] != null
      ? (new URL(request.url).searchParams.get('range') as DashboardRange)
      : 'today';
    const db = getDb();
    const today = shanghaiStart(0);
    const since = shanghaiStart(RANGES[range]);
    // A single day is shown hour by hour, longer ranges day by day.
    const bucket = range === 'today' ? 'HH24' : 'YYYY-MM-DD';
    const [gateway, totals, series, models, topUsers, loginCount, recentLogins, userCount] = await Promise.all([
      readGatewayModels(),
      db<Totals[]>`
        SELECT COUNT(*)::int AS calls, COALESCE(SUM(credits), 0) AS credits,
          COUNT(DISTINCT username_key)::int AS users,
          COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens, COALESCE(SUM(completion_tokens), 0) AS completion_tokens
        FROM ai_call_logs WHERE created_at >= ${since}
      `,
      db<SeriesRow[]>`
        SELECT to_char(created_at AT TIME ZONE 'Asia/Shanghai', '${bucket}') AS bucket, COUNT(*)::int AS calls,
          COALESCE(SUM(credits), 0) AS credits,
          COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens, COALESCE(SUM(completion_tokens), 0) AS completion_tokens
        FROM ai_call_logs WHERE created_at >= ${since}
        GROUP BY 1 ORDER BY 1
      `,
      db<ModelRow[]>`
        SELECT model, COUNT(*)::int AS calls, COALESCE(SUM(credits), 0) AS credits,
          COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens, COALESCE(SUM(completion_tokens), 0) AS completion_tokens
        FROM ai_call_logs WHERE created_at >= ${since}
        GROUP BY model ORDER BY 3 DESC
      `,
      db<TopUser[]>`
        SELECT u.username, COALESCE(SUM(l.credits), 0) AS credits
        FROM ai_call_logs l LEFT JOIN app_users u ON u.username_key = l.username_key
        WHERE l.created_at >= ${since}
        GROUP BY u.username ORDER BY 2 DESC LIMIT 8
      `,
      db<LoginCount[]>`
        SELECT COUNT(*) FILTER (WHERE success)::int AS ok, COUNT(*) FILTER (WHERE NOT success)::int AS failed
        FROM auth_events
        WHERE event IN ('login', 'admin_login', 'github_login') AND created_at >= ${today}
      `,
      db<LoginRow[]>`
        SELECT username_key, event, success, created_at FROM auth_events ORDER BY created_at DESC LIMIT 8
      `,
      db<Array<{ count: number }>>`SELECT COUNT(*)::int AS count FROM app_users`,
    ]);
    const number = (value: number | string) => Number(value);
    const tokens = (row: { prompt_tokens: number | string; completion_tokens: number | string }) =>
      number(row.prompt_tokens) + number(row.completion_tokens);
    const totalCalls = number(totals[0]?.calls ?? 0);
    return Response.json({
      range,
      gateway: { reachable: gateway.reachable, authorized: gateway.authorized },
      totals: {
        calls: totalCalls,
        credits: number(totals[0]?.credits ?? 0),
        users: number(totals[0]?.users ?? 0),
        tokens: tokens({ prompt_tokens: totals[0]?.prompt_tokens ?? 0, completion_tokens: totals[0]?.completion_tokens ?? 0 }),
        promptTokens: number(totals[0]?.prompt_tokens ?? 0),
        completionTokens: number(totals[0]?.completion_tokens ?? 0),
      },
      series: series.map((row) => ({
        bucket: row.bucket, calls: number(row.calls), credits: number(row.credits), tokens: tokens(row),
      })),
      models: models.map((row) => ({
        model: row.model, calls: number(row.calls), credits: number(row.credits), tokens: tokens(row),
      })),
      topUsers: topUsers.map((row) => ({ username: row.username ?? row.username, credits: number(row.credits) })),
      today: {
        logins: number(loginCount[0]?.ok ?? 0),
        failedLogins: number(loginCount[0]?.failed ?? 0),
        registeredUsers: number(userCount[0]?.count ?? 0),
      },
      recentLogins: recentLogins.map((row) => ({
        username: row.username_key, event: row.event, success: row.success,
        createdAt: new Date(row.created_at).toISOString(),
      })),
    }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiError(error);
  }
}
