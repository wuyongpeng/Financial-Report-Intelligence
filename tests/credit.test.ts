import assert from 'node:assert/strict';
import test from 'node:test';
import {
  creditCost,
  creditRateFor,
  defaultDailyCredit,
  extractModelUsage,
  formatCredit,
  parseCreditRates,
  type CreditRate,
} from '../lib/credit';
import { fetchChatCompletions } from '../lib/llm-gate';

const RATES: Record<string, CreditRate> = {
  default: { input: 0.0008, output: 0.004 },
  fast: { input: 0.0002, output: 0.001 },
};

test('credit cost multiplies input and output tokens by the price of the model that answered', () => {
  // Prices are yuan per 1,000 tokens and 1000 credits are 1 yuan, so credits are tokens times price.
  const usage = { promptTokens: 10_000, completionTokens: 500, totalTokens: 10_500 };
  assert.equal(creditCost(usage, 'fast', RATES), 2.5);
  assert.equal(creditCost(usage, 'unlisted-model', RATES), 10);
  // No configuration at all still yields the fallback price.
  assert.equal(creditCost(usage, 'unlisted-model', {}), 6);
  assert.equal(creditCost(usage, 'unlisted-model', { default: RATES.fast }), 2.5);
});

test('credit cost falls back to the total when a token count is missing', () => {
  assert.equal(creditCost({ promptTokens: null, completionTokens: 500, totalTokens: 10_500 }, 'm', RATES), 10);
  assert.equal(creditCost({ promptTokens: 1_000, completionTokens: null, totalTokens: null }, 'm', RATES), 0.8);
});

test('credit rates are read from LLM_CREDIT_RATES and invalid entries are dropped', () => {
  assert.deepEqual(parseCreditRates(JSON.stringify({
    default: { input: 0.1, output: 0.5 },
    ' model-a ': { input: 0.2, output: 0.6 },
    broken: { input: 'x', output: 0.6 },
    negative: { input: -1, output: 0.6 },
  })), {
    default: { input: 0.1, output: 0.5 },
    'model-a': { input: 0.2, output: 0.6 },
  });
  assert.deepEqual(parseCreditRates('not json'), {});
  assert.deepEqual(parseCreditRates('[1,2]'), {});
  assert.deepEqual(parseCreditRates(''), {});
  assert.deepEqual(creditRateFor('model-a', parseCreditRates('{"model-a":{"input":0.2,"output":0.6}}')), { input: 0.2, output: 0.6 });
});

test('the daily grant comes from USER_DAILY_CREDIT and falls back to 20', () => {
  assert.equal(defaultDailyCredit({}), 600);
  assert.equal(defaultDailyCredit({ USER_DAILY_CREDIT: '50' }), 50);
  assert.equal(defaultDailyCredit({ USER_DAILY_CREDIT: '0' }), 0);
  assert.equal(defaultDailyCredit({ USER_DAILY_CREDIT: '-5' }), 600);
  assert.equal(defaultDailyCredit({ USER_DAILY_CREDIT: '2.5' }), 600);
});

test('usage is read from a JSON response or from the last SSE event that has one', () => {
  const usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 };
  assert.deepEqual(extractModelUsage(JSON.stringify({ choices: [], usage })), {
    promptTokens: 100, completionTokens: 10, totalTokens: 110,
  });
  const stream = [
    'data: {"choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}',
    '',
    'data: {"choices":[],"usage":' + JSON.stringify(usage) + '}',
    '',
    'data: [DONE]',
    '',
    '',
  ].join('\n');
  assert.deepEqual(extractModelUsage(stream), { promptTokens: 100, completionTokens: 10, totalTokens: 110 });
  assert.equal(extractModelUsage('data: {"choices":[]}\n\ndata: [DONE]\n\n'), null);
  assert.equal(extractModelUsage(''), null);
});

test('credits are shown with at most one decimal', () => {
  assert.equal(formatCredit(12), '12');
  assert.equal(formatCredit(12.34), '12.3');
  assert.equal(formatCredit(0.04), '0');
});

test('a metered streaming request asks for usage and charges once the body has been read', async () => {
  const originalFetch = globalThis.fetch;
  const charged: Array<{ usage: unknown; model: string }> = [];
  let sentBody: Record<string, unknown> = {};
  let sentHeaders = new Headers();
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sentHeaders = new Headers(init?.headers);
    return new Response([
      'data: {"choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}',
      '',
      'data: {"choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":100,"total_tokens":1100}}',
      '',
      'data: [DONE]',
      '',
      '',
    ].join('\n'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  try {
    const response = await fetchChatCompletions(
      { stream: true, messages: [] },
      { providers: [{ id: 'gw', baseUrl: 'http://gw.invalid/v1', model: 'model-a', evaUser: 'alice', meter: { charge: (usage, model) => { charged.push({ usage, model }); } } }] },
    );
    const text = await response.text();
    assert.match(text, /"delta":\{"content":"hi"\}/);
    assert.match(text, /\[DONE\]/);
    assert.deepEqual(sentBody.stream_options, { include_usage: true });
    // The gateway limits each Eva user, so it has to know who is asking.
    assert.equal(sentHeaders.get('x-eva-user'), 'alice');
    assert.equal(charged.length, 1);
    assert.equal(charged[0].model, 'model-a');
    assert.deepEqual(charged[0].usage, { promptTokens: 1000, completionTokens: 100, totalTokens: 1100 });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a stream that is retried without stream_options is still charged', async () => {
  const originalFetch = globalThis.fetch;
  const charged: number[] = [];
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    if (calls === 1) return new Response('unknown parameter', { status: 400 });
    return new Response([
      'data: {"choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}',
      '',
      'data: {"choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":100,"total_tokens":1100}}',
      '',
      'data: [DONE]',
      '',
      '',
    ].join('\n'), { status: 200 });
  }) as typeof fetch;
  try {
    const response = await fetchChatCompletions(
      { stream: true, messages: [] },
      { providers: [{ id: 'gw', baseUrl: 'http://gw.invalid/v1', model: 'model-a', meter: { charge: (usage) => { charged.push(usage.totalTokens ?? 0); } } }] },
    );
    await response.text();
    assert.equal(calls, 2);
    assert.deepEqual(charged, [1100]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a request without a meter is sent unchanged', async () => {
  const originalFetch = globalThis.fetch;
  let sentBody: Record<string, unknown> = {};
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response('{"choices":[]}', { status: 200 });
  }) as typeof fetch;
  try {
    const response = await fetchChatCompletions(
      { stream: true, messages: [] },
      { providers: [{ id: 'gw', baseUrl: 'http://gw.invalid/v1', model: 'model-a' }] },
    );
    assert.equal(await response.text(), '{"choices":[]}');
    assert.equal('stream_options' in sentBody, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

