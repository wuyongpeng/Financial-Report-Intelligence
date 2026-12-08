import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('default compose does not start Postgres or publish 5432', () => {
  const compose = readFileSync(join(root, 'docker-compose.yml'), 'utf8');
  assert.doesNotMatch(compose, /^\s*db:\s*$/m);
  assert.doesNotMatch(compose, /postgres:16-alpine/);
  assert.doesNotMatch(compose, /["']5432:5432["']/);
  assert.match(compose, /^\s*app:\s*$/m);
  assert.match(compose, /^\s*worker:\s*$/m);
});

test('shared db helpers only target financial_report / finance_app', () => {
  const sql = readFileSync(join(root, 'scripts/provision-shared-db.sql'), 'utf8');
  const sh = readFileSync(join(root, 'scripts/import-financial-report-schema.sh'), 'utf8');
  assert.match(sql, /financial_report/);
  assert.match(sql, /finance_app/);
  assert.doesNotMatch(sql, /duiying|mega2026/i);
  assert.match(sh, /financial_report/);
  assert.match(sh, /ON_ERROR_STOP/);
});
