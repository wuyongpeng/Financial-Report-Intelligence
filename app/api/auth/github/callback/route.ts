import { apiError } from '@/lib/api';
import { appCookieHeader, appSessionUsername, createAppCookie } from '@/lib/auth';
import { createGithubAccount, recordAuthEvent, registrationOpen, usernameKey } from '@/lib/app-account';
import { ensureBackendSchema } from '@/lib/backend-schema';
import { getDb } from '@/lib/db';
import {
  fetchGitHubUser,
  githubStateCookie,
  githubStateFromRequest,
  validGithubState,
} from '@/lib/github-oauth';

export const dynamic = 'force-dynamic';

function redirect(path: string, setCookie?: string[]) {
  const headers = new Headers({ location: path, 'cache-control': 'no-store' });
  headers.append('set-cookie', githubStateCookie('', 0));
  for (const cookie of setCookie ?? []) headers.append('set-cookie', cookie);
  return new Response(null, { status: 302, headers });
}

/**
 * GitHub signs the request in. An account that is already attached signs in at once.
 * A signed-in Eva account gets GitHub attached to it. Anyone else gets a new account,
 * unless registration is closed.
 */
export async function GET(request: Request) {
  const code = new URL(request.url).searchParams.get('code');
  if (!validGithubState(githubStateFromRequest(request)) || !code) return redirect('/?login=failed');
  try {
    const github = await fetchGitHubUser(code);
    await ensureBackendSchema();
    const db = getDb();
    const attached = await db<Array<{ username_key: string }>>`
      SELECT username_key FROM github_identities WHERE github_id = ${github.githubId} LIMIT 1
    `;
    const current = appSessionUsername(request);
    const username = attached[0]?.username_key ?? (current ? usernameKey(current) : '');
    if (username) {
      if (!attached.length) {
        await db`INSERT INTO github_identities (github_id, username_key) VALUES (${github.githubId}, ${username})`;
      }
    } else if (registrationOpen()) {
      const created = await createGithubAccount(github.username);
      await db`INSERT INTO github_identities (github_id, username_key) VALUES (${github.githubId}, ${usernameKey(created)})`;
      await recordAuthEvent(created, 'github_login', true);
      return redirect('/', [appCookieHeader(createAppCookie(created))]);
    } else {
      return redirect('/?login=unbound');
    }
    await recordAuthEvent(username, 'github_login', true);
    return redirect('/', [appCookieHeader(createAppCookie(username))]);
  } catch (error) {
    return apiError(error);
  }
}
