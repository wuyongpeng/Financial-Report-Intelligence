import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createAdminCookie, createAppCookie, createDemoCookie } from '../lib/auth';
import { voiceCallerAllowed } from '../lib/voice/ws-proxy.mjs';

test('voice websocket allows registered users and admin sessions, and rejects guests', () => {
  const previousApp = process.env.APP_SESSION_SECRET;
  const previousAdmin = process.env.ADMIN_SESSION_SECRET;
  const previousDemo = process.env.APP_DEMO_ACCESS;
  process.env.APP_SESSION_SECRET = 'test-session-secret-at-least-24-characters';
  process.env.ADMIN_SESSION_SECRET = 'test-admin-secret-at-least-24-chars';
  process.env.APP_DEMO_ACCESS = 'true';
  try {
    const user = createAppCookie('alice');
    const admin = createAdminCookie();
    const demo = createDemoCookie();
    assert.equal(voiceCallerAllowed(`fri_app_session=${user}`), true);
    assert.equal(voiceCallerAllowed(`fri_admin_session=${admin}`), true);
    assert.equal(voiceCallerAllowed(`fri_app_session=${demo}`), false);
    assert.equal(voiceCallerAllowed(''), false);
    assert.equal(voiceCallerAllowed(undefined), false);
  } finally {
    if (previousApp === undefined) delete process.env.APP_SESSION_SECRET; else process.env.APP_SESSION_SECRET = previousApp;
    if (previousAdmin === undefined) delete process.env.ADMIN_SESSION_SECRET; else process.env.ADMIN_SESSION_SECRET = previousAdmin;
    if (previousDemo === undefined) delete process.env.APP_DEMO_ACCESS; else process.env.APP_DEMO_ACCESS = previousDemo;
  }
});

test('model and voice probe routes require an admin session', () => {
  for (const file of ['app/api/crawl/llm-probe/route.ts', 'app/api/crawl/voice-probe/route.ts']) {
    const source = readFileSync(file, 'utf8');
    assert.match(source, /requireAdmin\(request\)/);
  }
});
