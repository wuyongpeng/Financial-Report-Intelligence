import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { validGithubState } from '../lib/github-oauth';

const read = (path: string) => readFileSync(path, 'utf8');

test('模型管理 offers 概览, 数据看板, 模型 and 系统信息 between the other two groups', () => {
  const shell = read('app/admin/_components/admin-shell.tsx');
  const group = shell.slice(shell.indexOf("id: 'models'"), shell.indexOf("id: 'user'"));
  for (const item of ["href: '/admin/overview', label: '概览'", "href: '/admin/dashboard', label: '数据看板'", "href: '/admin/models', label: '模型'", "href: '/admin/system', label: '系统信息'"]) {
    assert.ok(group.includes(item), item);
  }
  assert.match(read('app/api/admin/overview/route.ts'), /requireAdmin/);
  assert.match(read('app/api/admin/overview/route.ts'), /auth_events/);
  assert.match(read('app/api/admin/overview/route.ts'), /searchParams.get\('range'\)/);
  // The admin area is navigated from a left sidebar.
  assert.match(read('app/admin/layout.tsx'), /<AdminSidebar \/>/);
  assert.match(read('app/admin/_components/admin-sidebar.tsx'), /aria-current=\{active \? 'page' : undefined\}/);
  assert.match(read('app/admin/_components/dashboard-page.tsx'), /<TrendChart/);
  assert.match(read('app/admin/system/page.tsx'), /registrationOpen/);
});

test('sign-in attempts are recorded and registration can be closed', () => {
  assert.match(read('app/api/auth/login/route.ts'), /recordAuthEvent\(username, 'login', Boolean\(account\)\)/);
  assert.match(read('app/api/auth/register/route.ts'), /recordAuthEvent\(created, 'register', true\)/);
  assert.match(read('app/api/auth/logout/route.ts'), /recordAuthEvent/);
  assert.match(read('app/api/admin/login/route.ts'), /'admin_login', false/);
  assert.match(read('lib/app-account.ts'), /if \(!registrationOpen\(\)\) throw new ApiError\(403, REGISTRATION_CLOSED_MESSAGE\)/);
});

test('check-in, usage and GitHub login exist for signed-in users', () => {
  assert.match(read('app/api/me/checkin/route.ts'), /claimDailyCheckin/);
  assert.match(read('app/api/me/usage/route.ts'), /ai_call_logs/);
  assert.match(read('components/account-access.tsx'), /setWorkspace\('usage'\)|panel === 'usage'/);
  assert.match(read('components/account-access.tsx'), /使用 GitHub 登录/);
  assert.match(read('app/api/auth/github/callback/route.ts'), /validGithubState/);
  assert.match(read('app/api/auth/github/callback/route.ts'), /registrationOpen\(\)/);
});

test('a GitHub callback state must carry a valid signature', () => {
  const previous = process.env.APP_SESSION_SECRET;
  process.env.APP_SESSION_SECRET = 'test-session-secret-at-least-24-characters';
  try {
    const sign = (value: string) => createHmac('sha256', process.env.APP_SESSION_SECRET!).update(value).digest('hex');
    assert.equal(validGithubState(null), false);
    assert.equal(validGithubState('nonce'), false);
    assert.equal(validGithubState('nonce.forged'), false);
    assert.equal(validGithubState(`nonce.${sign('nonce')}`), true);
    assert.equal(validGithubState(`other.${sign('nonce')}`), false);
  } finally {
    if (previous === undefined) delete process.env.APP_SESSION_SECRET;
    else process.env.APP_SESSION_SECRET = previous;
  }
});
