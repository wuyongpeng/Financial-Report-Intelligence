import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  parseSafeVoiceWsUrl,
  publicUserVoice,
  resolveVoiceUpstream,
} from '../lib/voice/user-voice.mjs';

const env = {
  VOICE_ASR_WS_URL: 'wss://voice-gateway.example.com/v1/passthrough/aigc/websocket?type=volcengine&model_id=volc-asr-v2',
  VOICE_TTS_WS_URL: 'wss://voice-gateway.example.com/v1/passthrough/aigc/websocket?type=volcengine&model_id=seed-tts-2.0',
  VOICE_API_KEY: 'system-voice-key',
  LLM_API_KEY: 'system-llm-key',
};

test('parseSafeVoiceWsUrl accepts wss/https with gateway query and normalizes https to wss', () => {
  const safe = parseSafeVoiceWsUrl('wss://speech.example.com/v1/ws?type=volcengine&model_id=volc-asr-v2');
  assert.equal(safe.hostname, 'speech.example.com');
  assert.match(safe.href, /model_id=volc-asr-v2/);
  assert.equal(parseSafeVoiceWsUrl('https://speech.example.com/v1/ws').href, 'wss://speech.example.com/v1/ws');
});

test('parseSafeVoiceWsUrl rejects plain ws, credentials, fragments, loopback and private hosts', () => {
  for (const bad of [
    'ws://speech.example.com/v1/ws',
    'http://speech.example.com/v1/ws',
    'wss://user:pass@speech.example.com/v1/ws',
    'wss://speech.example.com/v1/ws#frag',
    'wss://localhost/v1/ws',
    'wss://127.0.0.1/v1/ws',
    'wss://10.0.0.5/v1/ws',
    'wss://192.168.1.8/v1/ws',
    'wss://172.16.0.9/v1/ws',
    'wss://169.254.169.254/v1/ws',
    'wss://[::1]/v1/ws',
    'wss://gateway.internal/v1/ws',
    'not a url',
  ]) {
    assert.throws(() => parseSafeVoiceWsUrl(bad), undefined, bad);
  }
});

test('resolveVoiceUpstream keeps system env upstreams when the user saved nothing', () => {
  const asr = resolveVoiceUpstream('asr', null, env);
  assert.equal(asr.ok, true);
  assert.equal(asr.url, env.VOICE_ASR_WS_URL);
  assert.equal(asr.key, 'system-voice-key');
  assert.equal(asr.customHost, false);
  const tts = resolveVoiceUpstream('tts', {}, env);
  assert.equal(tts.url, env.VOICE_TTS_WS_URL);
  assert.equal(tts.key, 'system-voice-key');
});

test('resolveVoiceUpstream falls back to LLM_API_KEY when VOICE_API_KEY is empty', () => {
  const asr = resolveVoiceUpstream('asr', null, { ...env, VOICE_API_KEY: '' });
  assert.equal(asr.key, 'system-llm-key');
});

test('resolveVoiceUpstream applies a saved model name as model_id on the system URL', () => {
  const asr = resolveVoiceUpstream('asr', { model: 'volc-asr-next' }, env);
  assert.equal(new URL(asr.url).searchParams.get('model_id'), 'volc-asr-next');
  assert.equal(new URL(asr.url).searchParams.get('type'), 'volcengine');
  assert.equal(asr.key, 'system-voice-key');
  assert.equal(asr.customHost, false);
});

test('resolveVoiceUpstream uses the user key on the system URL when only a key is saved', () => {
  const tts = resolveVoiceUpstream('tts', { apiKey: 'user-key' }, env);
  assert.equal(tts.url, env.VOICE_TTS_WS_URL);
  assert.equal(tts.key, 'user-key');
});

test('resolveVoiceUpstream never sends the system key to a user-supplied host', () => {
  const missing = resolveVoiceUpstream('asr', { baseUrl: 'wss://speech.example.com/v1/ws' }, env);
  assert.equal(missing.ok, false);
  const custom = resolveVoiceUpstream('tts', {
    baseUrl: 'wss://speech.example.com/v1/ws?type=volcengine',
    apiKey: 'user-key',
    model: 'seed-tts-2.0',
  }, env);
  assert.equal(custom.ok, true);
  assert.equal(custom.customHost, true);
  assert.equal(custom.key, 'user-key');
  assert.equal(new URL(custom.url).hostname, 'speech.example.com');
  assert.equal(new URL(custom.url).searchParams.get('model_id'), 'seed-tts-2.0');
});

test('publicUserVoice never exposes key material and reports system Doubao models', () => {
  const pub = publicUserVoice({
    voice_asr_base_url: 'wss://speech.example.com/v1/ws',
    voice_asr_model: '',
    voice_asr_api_key: 'sk-secret-asr',
    voice_tts_base_url: null,
    voice_tts_model: null,
    voice_tts_api_key: null,
  }, env);
  assert.equal(pub.asr.custom, true);
  assert.equal(pub.asr.keyConfigured, true);
  assert.equal(pub.tts.custom, false);
  assert.equal(pub.asr.systemModel, 'volc-asr-v2');
  assert.equal(pub.tts.systemModel, 'seed-tts-2.0');
  const text = JSON.stringify(pub);
  assert.equal(text.includes('sk-secret'), false);
  assert.equal(text.includes('voice-gateway.example.com'), false);
  const empty = publicUserVoice(null, {});
  assert.equal(empty.asr.systemModel, 'volc-asr-v2');
  assert.equal(empty.tts.systemModel, 'seed-tts-2.0');
});

test('voice proxy registers client listeners before awaiting the per-user upstream lookup', () => {
  const source = readFileSync('lib/voice/ws-proxy.mjs', 'utf8');
  for (const kind of ['asr', 'tts']) {
    const awaitAt = source.indexOf(`await resolveSpeechTargetForCaller('${kind}'`);
    assert.ok(awaitAt > 0, kind);
    const handlerStart = source.lastIndexOf("wss.on('connection', async (client) => {", awaitAt);
    const segment = source.slice(handlerStart, awaitAt);
    assert.match(segment, /client\.on\('message'/, `${kind} message listener before await`);
    assert.match(segment, /client\.on\('close'/, `${kind} close listener before await`);
  }
  assert.match(source, /new WebSocket\(provider\.url, \{\s*headers: provider\.headers/);
});

test('voice settings page adds a 语音模型 block and keeps the left menu labels', () => {
  const dialog = readFileSync('app/reader-prefs-dialog.tsx', 'utf8');
  assert.match(dialog, /\{ id: 'model', label: '模型' \}/);
  assert.match(dialog, /\{ id: 'voice', label: '语音' \}/);
  const voiceTab = dialog.slice(dialog.indexOf("{tab === 'voice' ? ("), dialog.indexOf("{tab === 'profile' ? ("));
  assert.ok(voiceTab.indexOf('语速') < voiceTab.indexOf('<VoiceModelPanel />'));
  const panel = readFileSync('app/voice-model-panel.tsx', 'utf8');
  assert.match(panel, /<h4>语音模型<\/h4>/);
  assert.match(panel, /asr: '语音识别'/);
  assert.match(panel, /tts: '语音朗读'/);
  assert.match(panel, /volcengine（豆包语音）/);
  assert.match(panel, /tencent（腾讯云）/);
  assert.match(panel, /API Key/);
  assert.match(panel, /App ID \+ Access Token/);
  assert.match(panel, /SecretId/);
  assert.match(panel, /SecretKey/);
  assert.match(panel, /高级设置/);
  assert.match(panel, /测试连接/);
  assert.match(panel, /试听/);
  const route = readFileSync('app/api/me/voice/route.ts', 'utf8');
  assert.match(route, /appSessionUsername\(request\)/);
  assert.match(route, /401, '请先登录'/);
});
