import { appCookieHeader, appSessionUsername } from '@/lib/auth';
import { recordAuthEvent } from '@/lib/app-account';

export async function POST(request: Request) {
  await recordAuthEvent(appSessionUsername(request), 'logout', true);
  return Response.json({ ok: true }, { headers: { 'set-cookie': appCookieHeader('', new Date(0)), 'cache-control': 'no-store' } });
}
