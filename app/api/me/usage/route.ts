import { apiError, ApiError } from '@/lib/api';
import { appSessionUsername } from '@/lib/auth';
import { usernameKey } from '@/lib/app-account';
import { ensureBackendSchema } from '@/lib/backend-schema';
import { getDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

/** The signed-in account's own credits per day and most recent model calls. */
export async function GET(request: Request) {
  try {
    const username = appSessionUsername(request);
    if (!username) throw new ApiError(401, '请先登录');
    await ensureBackendSchema();
    const key = usernameKey(username);
    const db = getDb();
    const [counters, recent] = await Promise.all([
      db<Array<{ subject_key: string; spent: number }>>`
        SELECT subject_key, spent FROM credit_counters WHERE subject_key LIKE 'user-credit:' || ${key} || ':%'
      `,
      db<Array<{ model: string; prompt_tokens: number; completion_tokens: number; credits: number; created_at: Date | string }>>`
        SELECT model, prompt_tokens, completion_tokens, credits, created_at
        FROM ai_call_logs WHERE username_key = ${key}
        ORDER BY created_at DESC LIMIT 20
      `,
    ]);
    const days = counters
      .map((row) => ({ day: row.subject_key.slice(row.subject_key.lastIndexOf(':') + 1), credits: Number(row.spent) }))
      .filter((row) => /^\d{4}-\d{2}-\d{2}$/.test(row.day))
      .sort((a, b) => a.day.localeCompare(b.day));
    return Response.json({
      days,
      recent: recent.map((row) => ({
        model: row.model,
        promptTokens: row.prompt_tokens,
        completionTokens: row.completion_tokens,
        credits: row.credits,
        createdAt: new Date(row.created_at).toISOString(),
      })),
    }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiError(error);
  }
}
