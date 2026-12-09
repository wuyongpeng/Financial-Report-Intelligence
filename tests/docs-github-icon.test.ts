import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { safeGithubUrl } from '../lib/github-url';

test('GITHUB_URL empty or unset hides the GitHub icon', () => {
  for (const raw of [undefined, '', '   ']) {
    assert.equal(safeGithubUrl(raw), null);
  }
});

test('only http and https GITHUB_URL values are accepted', () => {
  assert.equal(safeGithubUrl('https://github.com/example/eva'), 'https://github.com/example/eva');
  assert.equal(safeGithubUrl('http://github.com/example/eva'), 'http://github.com/example/eva');
  for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,x', '//github.com/x', 'github.com/x', 'ftp://github.com/x', 'https://']) {
    assert.equal(safeGithubUrl(bad), null, bad);
  }
});

test('GitHub icon is removed from the 产品介绍 heading and sits on the global footer and docs corner', async () => {
  const page = await readFile(new URL('../app/docs/page.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /ArticleHeading/);
  assert.doesNotMatch(page, /splitLeadingHeading/);
  assert.doesNotMatch(page, /githubIconUrlForDocument/);
  assert.match(page, /<Markdown[\s\S]*\{content\}<\/Markdown>/);
  assert.match(page, /<GithubFooterIcon className="eva-docs-github-corner" \/>/);

  const icon = await readFile(new URL('../components/github-footer-icon.tsx', import.meta.url), 'utf8');
  assert.match(icon, /target="_blank"/);
  assert.match(icon, /rel="noopener noreferrer"/);
  assert.match(icon, /eva-github-faint/);

  const footer = await readFile(new URL('../components/product-workspace.tsx', import.meta.url), 'utf8');
  assert.match(footer, /pw-footer-github/);

  const env = await readFile(new URL('../.env.example', import.meta.url), 'utf8');
  assert.match(env, /^GITHUB_URL=$/m);
});
