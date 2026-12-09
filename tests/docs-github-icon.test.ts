import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import { ArticleHeading } from '../app/docs/github-icon';
import { githubIconUrlForDocument, safeGithubUrl, splitLeadingHeading } from '../lib/github-url';

/** Mirrors the docs page: lift the leading heading only when the icon applies. */
function renderArticle(documentName: string, env: Record<string, string | undefined>, content: string) {
  const githubUrl = githubIconUrlForDocument(documentName, env);
  const leading = githubUrl ? splitLeadingHeading(content) : null;
  const articleHeading = leading?.heading ?? null;
  const articleBody = leading ? leading.body : content;
  return renderToStaticMarkup(createElement(Fragment, null,
    articleHeading ? createElement(ArticleHeading, { githubUrl }, articleHeading) : null,
    createElement(Markdown, null, articleBody),
  ));
}

test('GITHUB_URL empty or unset hides the GitHub icon', () => {
  for (const raw of [undefined, '', '   ']) {
    assert.equal(safeGithubUrl(raw), null);
    assert.equal(githubIconUrlForDocument('产品介绍.md', { GITHUB_URL: raw }), null);
  }
  const html = renderArticle('产品介绍.md', { GITHUB_URL: '' }, '# 产品介绍\n\n正文');
  assert.match(html, /<h1>产品介绍<\/h1>/);
  assert.doesNotMatch(html, /eva-docs-github/);
});

test('non-empty https GITHUB_URL shows one icon beside the 产品介绍 heading only', () => {
  const url = 'https://github.com/example/eva';
  const html = renderArticle('产品介绍.md', { GITHUB_URL: '  ' + url + '  ' }, '# 产品介绍\n\n正文\n\n# 另一个标题');
  assert.ok(html.includes('<h1 class="eva-docs-title-with-github"><span>产品介绍</span><a href="' + url + '" target="_blank" rel="noopener noreferrer" class="eva-docs-github" aria-label="GitHub"'), html);
  assert.equal((html.match(/class="eva-docs-github"/g) || []).length, 1);
  assert.equal((html.match(/<h1[ >]/g) || []).length, 2);
  assert.match(html, /<h1>另一个标题<\/h1>/);
  assert.match(html, /<p>正文<\/p>/);

  for (const other of ['设计理念.md', '财报分析说明.md', '技术架构.md']) {
    assert.equal(githubIconUrlForDocument(other, { GITHUB_URL: url }), null);
    assert.doesNotMatch(renderArticle(other, { GITHUB_URL: url }, '# 设计理念'), /eva-docs-github/);
  }
});

test('only http and https GITHUB_URL values are accepted', () => {
  assert.equal(safeGithubUrl('http://github.com/example/eva'), 'http://github.com/example/eva');
  for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,x', '//github.com/x', 'github.com/x', 'ftp://github.com/x', 'https://']) {
    assert.equal(safeGithubUrl(bad), null, bad);
  }
});

test('splitLeadingHeading lifts only a leading level-1 ATX heading', () => {
  assert.deepEqual(splitLeadingHeading('# 产品介绍\n\n正文'), { heading: '产品介绍', body: '\n正文' });
  assert.equal(splitLeadingHeading('正文\n\n# 产品介绍'), null);
  assert.equal(splitLeadingHeading('## 二级标题\n'), null);
});

test('docs page lifts the heading only when the icon applies and .env.example lists GITHUB_URL empty', async () => {
  const page = await readFile(new URL('../app/docs/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /githubIconUrlForDocument\(document\.name\)/);
  assert.match(page, /const leading = githubUrl \? splitLeadingHeading\(content\) : null;/);
  assert.ok(page.includes('{articleHeading ? <ArticleHeading githubUrl={githubUrl}>{articleHeading}</ArticleHeading> : null}'));
  const env = await readFile(new URL('../.env.example', import.meta.url), 'utf8');
  assert.match(env, /^GITHUB_URL=$/m);
});
