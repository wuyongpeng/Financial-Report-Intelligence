import { apiError } from '@/lib/api';
import { appSessionUsername } from '@/lib/auth';
import { ApiError } from '@/lib/api';
import { claimDailyCheckin } from '@/lib/app-account';

export const dynamic = 'force-dynamic';

/** Add today's check-in credits to the signed-in account. */
export async function POST(request: Request) {
  try {
    const username = appSessionUsername(request);
    if (!username) throw new ApiError(401, '请先登录');
    return Response.json(
      { ok: true, ...(await claimDailyCheckin(username)) },
      { headers: { 'cache-control': 'no-store' } },
    );
  } catch (error) {
    return apiError(error);
  }
}
