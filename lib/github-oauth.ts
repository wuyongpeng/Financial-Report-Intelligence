import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** GitHub login needs an OAuth app: https://github.com/settings/developers */
export function githubOAuthConfigured() {
  return Boolean(process.env.GITHUB_OAUTH_CLIENT_ID && process.env.GITHUB_OAUTH_CLIENT_PASSWORD);
}

export function githubCallbackUrl() {
  return process.env.GITHUB_OAUTH_CALLBACK_URL ?? '';
}

function sign(value: string) {
  const secret = process.env.APP_SESSION_SECRET ?? '';
  return secret ? createHmac('sha256', secret).update(value).digest('hex') : '';
}

/** The state carries a signature so a forged callback cannot log anyone in. */
export function validGithubState(value: string | null | undefined) {
  if (!value) return false;
  const separator = value.lastIndexOf('.');
  if (separator <= 0) return false;
  const nonce = value.slice(0, separator);
  const signature = value.slice(separator + 1);
  const expected = Buffer.from(sign(nonce));
  const given = Buffer.from(signature);
  return expected.length > 0 && expected.length === given.length && timingSafeEqual(expected, given);
}

export function githubAuthorizeUrl() {
  const nonce = randomBytes(16).toString('hex');
  const url = new URL('https://github.com/login/oauth/authorize');
  url.searchParams.set('client_id', process.env.GITHUB_OAUTH_CLIENT_ID ?? '');
  url.searchParams.set('redirect_uri', githubCallbackUrl());
  url.searchParams.set('scope', 'read:user');
  url.searchParams.set('state', `${nonce}.${sign(nonce)}`);
  return url.href;
}

export const GITHUB_STATE_COOKIE = 'eva_oauth_state';

export function githubStateCookie(value: string, maxAgeSeconds: number) {
  const parts = [`${GITHUB_STATE_COOKIE}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSeconds}`];
  if (process.env.COOKIE_SECURE === 'true') parts.push('Secure');
  return parts.join('; ');
}

export function githubStateFromRequest(request: Request) {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === GITHUB_STATE_COOKIE) return decodeURIComponent(rest.join('='));
  }
  return null;
}

/** Exchange the callback code for the GitHub account it belongs to. */
export async function fetchGitHubUser(code: string): Promise<{ githubId: string; username: string }> {
  const options = { cache: 'no-store' as const, signal: AbortSignal.timeout(10_000) };
  const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
    ...options,
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({
      client_id: process.env.GITHUB_OAUTH_CLIENT_ID,
      client_secret: process.env.GITHUB_OAUTH_CLIENT_PASSWORD,
      code,
      redirect_uri: githubCallbackUrl(),
    }),
  });
  const token = await tokenResponse.json().catch(() => ({})) as { access_token?: string };
  if (!token.access_token) throw new Error('GitHub did not return an access token');
  const userResponse = await fetch('https://api.github.com/user', {
    ...options,
    headers: { authorization: `Bearer ${token.access_token}`, accept: 'application/vnd.github+json' },
  });
  if (!userResponse.ok) throw new Error('GitHub user could not be read');
  const user = await userResponse.json() as { id?: number; login?: string };
  if (typeof user.id !== 'number' || !user.login) throw new Error('GitHub user is incomplete');
  return { githubId: String(user.id), username: user.login };
}
