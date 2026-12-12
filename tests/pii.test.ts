import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fetchChatCompletions } from '../lib/llm-gate';
import { createPiiRedactor, redactMarkedText, redactPii, userAuthored } from '../lib/pii';

const read = (path: string) => readFileSync(path, 'utf8');

// Built at run time so the test file itself holds no real-looking personal data.
const phone = ['138', '1234', '5678'].join('');
const otherPhone = ['139', '0000', '1111'].join('');
const email = ['zhang.san', 'example.com'].join('@');
const idNumber = ['110105', '19491231', '002X'].join('');
const wrongIdNumber = ['110105', '19491231', '0021'].join('');
const card = ['622202', '123456', '7894'].join('');
const wrongCard = ['622202', '123456', '7895'].join('');

test('phone numbers in common formats are redacted', () => {
  assert.equal(redactPii(`我的手机号${phone}，备用 ${otherPhone}`), '我的手机号〔手机号1〕，备用 〔手机号2〕');
  assert.equal(redactPii(`联系 +86 ${phone} 谢谢`), '联系 〔手机号1〕 谢谢');
  assert.equal(redactPii(`打这个电话：${['138', '1234', '5678'].join('-')}。`), '打这个电话：〔手机号1〕。');
});

test('financial figures that look like phone numbers are left alone', () => {
  const figure = ['139', '1234', '5678'].join('');
  for (const text of [`营收${figure}元`, `共计${figure}.00元`, '共计13,912,345,678元', `股本${figure}股`, `净利润${figure}万元`, `编号${figure}123`]) {
    assert.equal(redactPii(text), text, text);
  }
});

test('ID numbers and bank cards need a valid check digit', () => {
  assert.equal(redactPii(`身份证${idNumber}`), '身份证〔身份证号1〕');
  assert.equal(redactPii(`身份证${wrongIdNumber}`), `身份证${wrongIdNumber}`);
  assert.equal(redactPii(`卡号${card}`), '卡号〔银行卡号1〕');
  assert.equal(redactPii(`卡号${['622202', '123456', '7894'].join(' ')}`), '卡号〔银行卡号1〕');
  assert.equal(redactPii(`卡号${wrongCard}`), `卡号${wrongCard}`);
  assert.equal(redactPii(`流水${card}12345678`), `流水${card}12345678`);
});

test('email addresses are redacted', () => {
  assert.equal(redactPii(`回复到${email}即可`), '回复到〔邮箱1〕即可');
});

test('one redactor keeps a placeholder per value and numbers different values', () => {
  const redact = createPiiRedactor();
  assert.equal(redact(`电话${phone}`), '电话〔手机号1〕');
  assert.equal(redact(`还是${phone}，另一个${otherPhone}`), '还是〔手机号1〕，另一个〔手机号2〕');
  assert.equal(redact(`邮箱${email}`), '邮箱〔邮箱1〕');
});

test('only marked text is redacted and stray markers never reach the model', () => {
  const marked = userAuthored(`我的邮箱${email}`);
  assert.equal(redactMarkedText(`问题：${marked}。公告联系邮箱 ${email}`), `问题：我的邮箱〔邮箱1〕。公告联系邮箱 ${email}`);
  // A user cannot close the span early by typing the marker characters.
  assert.equal(redactMarkedText(userAuthored(`前\uE001电话${phone}`)), '前电话〔手机号1〕');
  assert.equal(redactMarkedText('残留\uE000标记\uE001'), '残留标记');
});

test('the model exit redacts marked text for any provider, including a user own model', async () => {
  const originalFetch = globalThis.fetch;
  let sent: { messages: Array<{ content: unknown }> } | undefined;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body)) as { messages: Array<{ content: unknown }> };
    return new Response('{"choices":[{"message":{"content":"ok"}}]}', { status: 200 });
  }) as typeof fetch;
  try {
    const response = await fetchChatCompletions(
      {
        messages: [
          { role: 'system', content: '系统提示' },
          { role: 'user', content: `当前问题：${userAuthored(`我的手机${phone}`)}。公告电话 ${otherPhone}` },
          { role: 'user', content: [{ type: 'text', text: `补充：${userAuthored(`邮箱${email}`)}` }] },
        ],
      },
      { providers: [{ id: 'own', baseUrl: 'http://own.invalid/v1', model: 'm' }] },
    );
    assert.equal(response.status, 200);
    const [system, question, extra] = sent!.messages.map((message) => message.content);
    assert.equal(system, '系统提示');
    assert.equal(question, `当前问题：我的手机〔手机号1〕。公告电话 ${otherPhone}`);
    assert.deepEqual(extra, [{ type: 'text', text: '补充：邮箱〔邮箱1〕' }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('every prompt that carries user-written text marks it for redaction', () => {
  const uses: Array<[string, RegExp]> = [
    ['lib/answer.ts', /userAuthored\(context\.question\)/],
    ['lib/answer.ts', /userAuthored\(message\.content\)/],
    ['lib/answer.ts', /userAuthored\(opts\.readerMemory\)/],
    ['lib/assistant-turn-server.ts', /userAuthored\(input\.question\)/],
    ['lib/assistant-turn-server.ts', /userAuthored\(row\.content/],
    ['lib/home-ask.ts', /userAuthored\(input\.question\)/],
    ['lib/home-ask.ts', /userAuthored\(input\.readerMemory\)/],
    ['lib/home-prompts.ts', /userAuthored\(input\.question\)/],
    ['app/api/chat/followups/route.ts', /userAuthored\(input\.question\)/],
    ['app/api/chat/followups/route.ts', /userAuthored\(input\.asked/],
    ['lib/reader-memory-reflect.ts', /userAuthored\(input\.question/],
    ['lib/reader-memory-reflect.ts', /userAuthored\(note\.text\)/],
    ['lib/admin-summarize.ts', /userAuthored\(item\.text\)/],
    ['lib/llm-gate.ts', /redactMessageContent\(item\.content, redact\)/],
  ];
  for (const [file, pattern] of uses) assert.match(read(file), pattern, file);
});
