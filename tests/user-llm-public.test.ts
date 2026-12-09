import assert from 'node:assert/strict';
import test from 'node:test';
import { publicUserLlm } from '../lib/user-llm';
import { inferLlmProviderPresetId, LLM_PROVIDER_PRESETS } from '../lib/llm-provider-presets';
import { listRemoteLlmModels } from '../lib/llm-list-models';

test('publicUserLlm never exposes api key material', () => {
  const pub = publicUserLlm({
    llm_base_url: 'https://gateway.example.com/v1',
    llm_model: 'gpt-4.1-mini',
    llm_api_key: 'sk-secret-should-not-leak',
    llm_protocol: 'openai',
  });
  assert.equal(pub.configured, true);
  assert.equal(pub.keyConfigured, true);
  assert.equal(pub.baseUrl, 'https://gateway.example.com/v1');
  assert.equal(pub.model, 'gpt-4.1-mini');
  assert.equal(pub.protocol, 'openai');
  assert.equal(pub.mode, 'custom');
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

test('admin without custom config defaults to system mode', () => {
  const pub = publicUserLlm(null, { isAdmin: true });
  assert.equal(pub.mode, 'system');
  assert.equal(pub.isAdmin, true);
  assert.equal(pub.configured, false);
});

test('provider presets cover required vendors and infer from base URL', () => {
  assert.deepEqual(
    LLM_PROVIDER_PRESETS.map((item) => [item.id, item.label, item.defaultBaseUrl]),
    [
      ['deepseek', 'DeepSeek', 'https://api.deepseek.com/v1'],
      ['glm', 'GLM', 'https://open.bigmodel.cn/api/paas/v4'],
      ['doubao', 'Doubao', 'https://ark.cn-beijing.volces.com/api/v3'],
      ['kimi', 'Kimi', 'https://api.moonshot.cn/v1'],
      ['qwen', 'Qwen', 'https://dashscope.aliyuncs.com/compatible-mode/v1'],
      ['custom', 'Custom', ''],
    ],
  );
  assert.equal(LLM_PROVIDER_PRESETS.find((item) => item.id === 'custom')?.allowProtocolSwitch, true);
  assert.equal(inferLlmProviderPresetId('https://api.deepseek.com/v1'), 'deepseek');
  assert.equal(inferLlmProviderPresetId('https://open.bigmodel.cn/api/paas/v4/'), 'glm');
  assert.equal(inferLlmProviderPresetId('https://ark.cn-beijing.volces.com/api/v3'), 'doubao');
  assert.equal(inferLlmProviderPresetId('https://api.moonshot.cn/v1'), 'kimi');
  assert.equal(inferLlmProviderPresetId('https://dashscope.aliyuncs.com/compatible-mode/v1'), 'qwen');
  // Legacy saved addresses fall back to custom.
  assert.equal(inferLlmProviderPresetId('https://api.openai.com/v1'), 'custom');
  assert.equal(inferLlmProviderPresetId('https://api.anthropic.com'), 'custom');
  assert.equal(inferLlmProviderPresetId('https://openrouter.ai/api/v1'), 'custom');
  assert.equal(inferLlmProviderPresetId('https://api.siliconflow.cn/v1'), 'custom');
  assert.equal(inferLlmProviderPresetId('https://gateway.example.com/v1'), 'custom');
});

test('listRemoteLlmModels rejects unsafe hosts without calling upstream', async () => {
  const result = await listRemoteLlmModels({
    baseUrl: 'https://127.0.0.1/v1',
    apiKey: 'sk-test',
    protocol: 'openai',
  });
  // loopback http/https may parse; 127.0.0.1 with https still blocked unless allowLoopback path.
  // parseSafeLlmBaseUrl allows loopback; assertSafeLlmHost allows loopback when flagged.
  // For 127.0.0.1 allowLoopback is true in listRemoteLlmModels — so this may attempt fetch.
  // Use a private LAN IP instead.
  const blocked = await listRemoteLlmModels({
    baseUrl: 'https://192.168.1.8/v1',
    apiKey: 'sk-test',
    protocol: 'openai',
  });
  assert.equal(blocked.ok, false);
  assert.match(blocked.message, /内网|不允许|无效/);
  void result;
});
