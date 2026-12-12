import { apiError, ApiError, readObject, uuid } from '@/lib/api';
import {
  accountIsUnlimited,
  parseDailyCredit,
  unlimitedSource,
  type AdminUserRecord,
} from '@/lib/admin-users';
import { generateTemporaryPassword, hashPassword, isUnlimitedUsername, shanghaiDate } from '@/lib/app-account';
import { requireAdmin } from '@/lib/auth';
import { ensureBackendSchema } from '@/lib/backend-schema';
import { getDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

type UserRow = {
  id: string;
  username: string;
  created_at: string | Date;
  daily_credit: number;
  unlimited: boolean;
  disabled_at: string | Date | null;
  credit_spent: number | null;
  calls_today: number | null;
  calls_total: number | null;
  last_ask_at: string | Date | null;
};

function iso(value: string | Date | null | undefined) {
  if (value == null || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  const text = String(value);
  return text || null;
}

function mapUser(row: UserRow): AdminUserRecord {
  const dbUnlimited = Boolean(row.unlimited);
  const envUnlimited = isUnlimitedUsername(row.username);
  const source = unlimitedSource(envUnlimited, dbUnlimited);
  return {
    id: String(row.id),
    username: row.username,
    createdAt: iso(row.created_at) ?? '',
    creditSpent: Number(row.credit_spent ?? 0),
    callsToday: Number(row.calls_today ?? 0),
    callsTotal: Number(row.calls_total ?? 0),
    dailyCredit: Number(row.daily_credit),
    unlimited: accountIsUnlimited(envUnlimited, dbUnlimited),
    unlimitedSource: source,
    disabledAt: iso(row.disabled_at),
    lastAskAt: iso(row.last_ask_at),
  };
}

export async function GET(request: Request) {
  const denied = requireAdmin(request);
  if (denied) return denied;
  try {
    await ensureBackendSchema();
    const db = getDb();
    const today = new Date(`${shanghaiDate()}T00:00:00+08:00`);
    const rows = await db<UserRow[]>`
      SELECT
        u.id,
        u.username,
        u.created_at,
        u.daily_credit,
        u.unlimited,
        u.disabled_at,
        COALESCE(cc.spent, 0) AS credit_spent,
        cc.updated_at AS last_ask_at,
        (SELECT COUNT(*)::int FROM ai_call_logs l WHERE l.username_key = u.username_key AND l.created_at >= ${today}) AS calls_today,
        (SELECT COUNT(*)::int FROM ai_call_logs l WHERE l.username_key = u.username_key) AS calls_total
      FROM app_users u
      LEFT JOIN credit_counters cc
        ON cc.subject_key = 'user-credit:' || u.username_key || ':' || ${shanghaiDate()}
      ORDER BY u.created_at DESC
      LIMIT 500
    `;
    const items = rows.map(mapUser);
    return Response.json({ items }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiError(error);
  }
}

export async function PATCH(request: Request) {
  const denied = requireAdmin(request);
  if (denied) return denied;
  try {
    const body = await readObject(request);
    const id = uuid(body.id, 'id');
    const action = typeof body.action === 'string' ? body.action : '';
    let dailyCredit: number | undefined;
    let unlimited: boolean | undefined;
    let disabled: boolean | undefined;
    if (action === 'set_credit') {
      try {
        dailyCredit = parseDailyCredit(body.credit);
      } catch (error) {
        throw new ApiError(400, error instanceof Error ? error.message : '每日积分无效');
      }
    } else if (action === 'set_unlimited') {
      if (typeof body.unlimited !== 'boolean') throw new ApiError(400, 'unlimited 须为布尔值');
      unlimited = body.unlimited;
    } else if (action === 'set_disabled') {
      if (typeof body.disabled !== 'boolean') throw new ApiError(400, 'disabled 须为布尔值');
      disabled = body.disabled;
    } else if (action === 'reset_password') {
      // validated below after schema; no extra fields
    } else {
      throw new ApiError(400, '操作无效');
    }

    await ensureBackendSchema();
    const db = getDb();
    if (action === 'set_credit') {
      const rows = await db`UPDATE app_users SET daily_credit=${dailyCredit!}, updated_at=NOW() WHERE id=${id} RETURNING id`;
      if (!rows.length) throw new ApiError(404, '用户不存在');
    } else if (action === 'set_unlimited') {
      const rows = await db`UPDATE app_users SET unlimited=${unlimited!}, updated_at=NOW() WHERE id=${id} RETURNING id`;
      if (!rows.length) throw new ApiError(404, '用户不存在');
    } else if (action === 'reset_password') {
      const temporaryPassword = generateTemporaryPassword();
      const passwordHash = await hashPassword(temporaryPassword);
      const rows = await db<{ username: string }[]>`
        UPDATE app_users SET password_hash=${passwordHash}, updated_at=NOW() WHERE id=${id} RETURNING username
      `;
      if (!rows.length) throw new ApiError(404, '用户不存在');
      return Response.json(
        { ok: true, username: rows[0].username, temporaryPassword },
        { headers: { 'cache-control': 'no-store' } },
      );
    } else if (disabled) {
      const rows = await db`UPDATE app_users SET disabled_at=COALESCE(disabled_at, NOW()), updated_at=NOW() WHERE id=${id} RETURNING id`;
      if (!rows.length) throw new ApiError(404, '用户不存在');
    } else {
      const rows = await db`UPDATE app_users SET disabled_at=NULL, updated_at=NOW() WHERE id=${id} RETURNING id`;
      if (!rows.length) throw new ApiError(404, '用户不存在');
    }
    return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiError(error);
  }
}
