import { githubAuthorizeUrl, githubCallbackUrl, githubOAuthConfigured, githubStateCookie } from '@/lib/github-oauth';

export const dynamic = 'force-dynamic';

/** Start GitHub login. A signed-in account that comes back here gets GitHub attached to it. */
export async function GET() {
  if (!githubOAuthConfigured() || !githubCallbackUrl()) {
    return Response.json({ error: 'GitHub 登录未配置' }, { status: 404 });
  }
  const authorizeUrl = new URL(githubAuthorizeUrl());
  const state = authorizeUrl.searchParams.get('state') ?? '';
  return new Response(null, {
    status: 302,
    headers: { location: authorizeUrl.href, 'set-cookie': githubStateCookie(state, 600), 'cache-control': 'no-store' },
  });
}
