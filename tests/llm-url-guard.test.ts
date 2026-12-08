import assert from 'node:assert/strict';
import test from 'node:test';
import { parseSafeLlmBaseUrl } from '../lib/llm-url-guard';

test('parseSafeLlmBaseUrl accepts https base URLs and localhost http', () => {
  assert.equal(parseSafeLlmBaseUrl('https://gateway.example.com/v1').href, 'https://gateway.example.com/v1');
  assert.equal(parseSafeLlmBaseUrl('http://127.0.0.1:8080/v1').hostname, '127.0.0.1');
});

test('parseSafeLlmBaseUrl rejects credentials, query, fragment, non-local http, and metadata hosts', () => {
  assert.throws(() => parseSafeLlmBaseUrl('https://user:pass@gateway.example.com/v1'));
  assert.throws(() => parseSafeLlmBaseUrl('https://gateway.example.com/v1?x=1'));
  assert.throws(() => parseSafeLlmBaseUrl('https://gateway.example.com/v1#frag'));
  assert.throws(() => parseSafeLlmBaseUrl('http://gateway.example.com/v1'));
  assert.throws(() => parseSafeLlmBaseUrl('https://169.254.169.254/v1'));
  assert.throws(() => parseSafeLlmBaseUrl('https://192.168.1.8/v1'));
  assert.throws(() => parseSafeLlmBaseUrl('https://10.0.0.5/v1'));
});
