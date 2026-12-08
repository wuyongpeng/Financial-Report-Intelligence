import assert from 'node:assert/strict';
import test from 'node:test';
import { publicUserLlm } from '../lib/user-llm';

test('publicUserLlm never exposes api key material', () => {
  const pub = publicUserLlm({
    llm_base_url: 'https://gateway.example.com/v1',
    llm_model: 'gpt-4.1-mini',
    llm_api_key: 'sk-secret-should-not-leak',
  });
  assert.equal(pub.configured, true);
  assert.equal(pub.keyConfigured, true);
  assert.equal(pub.baseUrl, 'https://gateway.example.com/v1');
  assert.equal(pub.model, 'gpt-4.1-mini');
  assert.equal(JSON.stringify(pub).includes('sk-secret'), false);
});

test('publicUserLlm reports unconfigured when key missing', () => {
  const pub = publicUserLlm({
    llm_base_url: 'https://gateway.example.com/v1',
    llm_model: 'gpt-4.1-mini',
    llm_api_key: '',
  });
  assert.equal(pub.configured, false);
  assert.equal(pub.keyConfigured, false);
});
