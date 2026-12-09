import assert from 'node:assert/strict';
import test from 'node:test';
import { createHmac } from 'node:crypto';
import {
  GatewayAsrProvider,
  GatewayTtsProvider,
  VolcengineAsrProvider,
  VolcengineTtsProvider,
  buildTencentAsrUrl,
  buildTencentTtsUrl,
  decodeVolcAsrFrame,
  decodeVolcTtsFrame,
  encodeVolcTtsEvent,
  encodeGatewayAudioFrame,
} from '../lib/voice/speech-providers.mjs';
import { mergeProfileInput, publicProfile } from '../lib/voice/speech-profiles.mjs';

test('gateway ASR provider keeps the old wire format: JSON config, 12-byte audio header, JSON last packet', () => {
  const provider = new GatewayAsrProvider({ url: 'wss://gw.example.com/ws?type=volcengine', key: 'k', model: 'volc-asr-v2' });
  assert.equal(provider.headers['X-Api-Key'], 'k');
  assert.equal(new URL(provider.url).searchParams.get('model_id'), 'volc-asr-v2');
  const init = provider.onOpen();
  assert.equal(init.frames[0].binary, false);
  assert.equal(JSON.parse(String(init.frames[0].data)).request.model_name, 'bigmodel');
  const audio = provider.encodeAudio(Buffer.from([1, 2, 3]));
  assert.equal(audio.binary, true);
  const frame = audio.data as Buffer;
  assert.equal(frame[0], 0x11);
  assert.equal(frame[1], 0x21);
  assert.equal(frame.readUInt32BE(4), 2);
  assert.deepEqual([...frame.subarray(12)], [1, 2, 3]);
  assert.deepEqual(frame, encodeGatewayAudioFrame(2, Buffer.from([1, 2, 3])));
  assert.equal(provider.encodeEnd().data, JSON.stringify({ is_last_package: 1 }));
  const events = provider.decode(JSON.stringify({ payload_msg: JSON.stringify({ result: { text: '你好' } }) }), false);
  assert.deepEqual(events.map((e) => e.type), ['ack', 'partial']);
});

test('gateway TTS provider sends the session JSON on open and plain text chunks', () => {
  const provider = new GatewayTtsProvider({ url: 'wss://gw.example.com/tts', key: 'k' });
  const init = provider.onOpen();
  assert.equal(init.ready, true);
  assert.equal(JSON.parse(String(init.frames[0].data)).namespace, 'BidirectionalTTS');
  assert.deepEqual(provider.encodeText('你好'), [{ binary: false, data: '你好' }]);
  assert.equal(provider.encodeEnd()[0].data, JSON.stringify({ type: 'end' }));
});

test('official volcengine ASR uses header auth and gzip binary frames', () => {
  const provider = new VolcengineAsrProvider({
    url: 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel',
    config: { authMode: 'appToken', appId: 'app-1', accessToken: 'token-1', model: 'volc.seedasr.sauc.duration' },
  });
  assert.equal(provider.headers['X-Api-App-Key'], 'app-1');
  assert.equal(provider.headers['X-Api-Access-Key'], 'token-1');
  assert.equal(provider.headers['X-Api-Key'], undefined);
  assert.equal(provider.headers['X-Api-Resource-Id'], 'volc.seedasr.sauc.duration');
  const init = provider.onOpen();
  assert.equal(init.frames[0].binary, true);
  const decoded = decodeVolcAsrFrame(init.frames[0].data);
  assert.equal(decoded?.type, 0b0001);
  assert.equal((decoded?.payload as { request: { model_name: string } }).request.model_name, 'bigmodel');
  const keyOnly = new VolcengineAsrProvider({ url: 'wss://x.example.com', config: { authMode: 'apiKey', apiKey: 'ak' } });
  assert.equal(keyOnly.headers['X-Api-Key'], 'ak');
  assert.equal(keyOnly.headers['X-Api-App-Key'], undefined);
});

test('official volcengine TTS StartConnection frame matches documented bytes', () => {
  const frame = encodeVolcTtsEvent(1, '', {});
  assert.equal(frame.toString('hex'), '11141000' + '00000001' + '00000002' + '7b7d');
  const decoded = decodeVolcTtsFrame(frame);
  assert.equal(decoded?.event, 1);
  const provider = new VolcengineTtsProvider({ url: 'wss://openspeech.bytedance.com/api/v3/tts/bidirection', config: { apiKey: 'ak', model: 'seed-tts-2.0', voice: 'zh_female_vv_uranus_bigtts' } });
  assert.equal(provider.headers['X-Api-Resource-Id'], 'seed-tts-2.0');
  const started = encodeVolcTtsEvent(50, '', {});
  const events = provider.decode(started, true);
  assert.equal(events[0].type, 'send');
  const session = decodeVolcTtsFrame(events[0].frames[0].data);
  assert.equal(session?.event, 100);
});

test('tencent ASR URL is signed with HMAC-SHA1 over sorted query', () => {
  const url = buildTencentAsrUrl({
    endpoint: '',
    config: { appId: '1259220000', secretId: 'AKIDxxx', secretKey: 'secret', model: '16k_zh' },
    now: 1673408372,
    voiceId: 'c64385ee-3e5c-4fc5-bbfd-7c71addb35b0',
    nonce: 1673408372,
  });
  const parsed = new URL(url);
  assert.equal(parsed.pathname, '/asr/v2/1259220000');
  const params: Record<string, string> = {};
  parsed.searchParams.forEach((v, k) => { params[k] = v; });
  const signature = params.signature;
  delete params.signature;
  const source = `asr.cloud.tencent.com/asr/v2/1259220000?${Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('&')}`;
  assert.equal(signature, createHmac('sha1', 'secret').update(source).digest('base64'));
  assert.equal(params.voice_format, '1');
});

test('tencent TTS URL signature includes the GET prefix and mp3 codec', () => {
  const { url } = buildTencentTtsUrl({
    endpoint: '',
    config: { appId: '1300460000', secretId: 'AKIDyyy', secretKey: 'secret2', voice: '101001' },
    now: 1688610905,
    sessionId: 'b78ae3ba-1ba5-11ee-a106-768645a5c72a',
  });
  const parsed = new URL(url);
  const params: Record<string, string> = {};
  parsed.searchParams.forEach((v, k) => { params[k] = v; });
  const signature = params.Signature;
  delete params.Signature;
  const source = `GETtts.cloud.tencent.com/stream_wsv2?${Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('&')}`;
  assert.equal(signature, createHmac('sha1', 'secret2').update(source).digest('base64'));
  assert.equal(params.Codec, 'mp3');
  assert.equal(params.VoiceType, '101001');
});

test('speech profile merge keeps stored secrets on blank input and public view hides them', async () => {
  const stored = {
    provider: 'tencent', authMode: 'apiKey', apiKey: '', appId: '1300', accessToken: '',
    secretId: 'AKIDstored', secretKey: 'sk-stored', endpoint: '', model: '', voice: '101001',
  };
  const merged = await mergeProfileInput('tts', stored, { provider: 'tencent', appId: '1300', secretKey: '', voice: '101004' });
  assert.equal(merged?.secretKey, 'sk-stored');
  assert.equal(merged?.secretId, 'AKIDstored');
  assert.equal(merged?.voice, '101004');
  const pub = publicProfile(merged, 'tts', {});
  assert.equal(pub.secretKeyConfigured, true);
  assert.equal(JSON.stringify(pub).includes('sk-stored'), false);
  assert.equal(JSON.stringify(pub).includes('AKIDstored'), false);
  const reset = await mergeProfileInput('tts', stored, { reset: true });
  assert.equal(reset, null);
  await assert.rejects(() => mergeProfileInput('asr', null, { provider: 'volcengine', authMode: 'apiKey' }));
});

test('speech profile rejects private or loopback custom endpoints', async () => {
  await assert.rejects(() => mergeProfileInput('asr', null, { provider: 'volcengine', apiKey: 'k', endpoint: 'wss://127.0.0.1/ws' }));
  await assert.rejects(() => mergeProfileInput('asr', null, { provider: 'volcengine', apiKey: 'k', endpoint: 'wss://10.1.2.3/ws' }));
});
