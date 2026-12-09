/**
 * "测试连接 / 试听": open a short upstream connection with the profile from the
 * current form (stored secrets fill blank secret fields), check auth, and for TTS
 * synthesize one short sentence returned as base64 mp3.
 */
import { WebSocket } from 'ws';
import { createRealtimeAsrProvider, createRealtimeTtsProvider } from './speech-providers.mjs';
import { officialEndpoint } from './speech-profiles.mjs';
import { parseSafeVoiceWsUrl, assertSafeVoiceHost, clean } from './user-voice.mjs';

const TEST_TIMEOUT_MS = 12_000;
const PREVIEW_TEXT = '你好，我是 Eva。';

export function describeHandshakeError(err) {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const status = raw.match(/Unexpected server response:\s*(\d{3})/i)?.[1];
  if (status === '401') return '鉴权失败（HTTP 401），请检查密钥。';
  if (status === '403') return '未开通服务或无权限（HTTP 403），请检查资源权限。';
  if (status) return `上游握手被拒（HTTP ${status}）。`;
  if (/ENOTFOUND|getaddrinfo|EAI_AGAIN/i.test(raw)) return 'DNS 解析失败，接口地址不可达。';
  if (/timed out|Timeout|ETIMEDOUT/i.test(raw)) return '连接超时。';
  if (/ECONNREFUSED/i.test(raw)) return '连接被拒绝。';
  return '连接失败，请检查接口地址和凭证。';
}

async function targetFor(kind, profile) {
  const endpoint = clean(profile.endpoint) || officialEndpoint(profile.provider, kind);
  if (profile.endpoint) {
    const safe = parseSafeVoiceWsUrl(endpoint);
    await assertSafeVoiceHost(safe.hostname);
  }
  return { dialect: profile.provider, url: endpoint, config: profile };
}

function sendFrame(ws, frame) {
  if (ws.readyState === WebSocket.OPEN) ws.send(frame.binary ? frame.data : String(frame.data));
}

export async function testSpeechProfile(kind, profile) {
  const target = await targetFor(kind, profile);
  const provider = kind === 'asr' ? createRealtimeAsrProvider(target) : createRealtimeTtsProvider(target);
  return new Promise((resolve) => {
    let settled = false;
    let ws;
    const audio = [];
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws?.close(); } catch { /* ignore */ }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, message: '连接超时，未收到上游确认。' }), TEST_TIMEOUT_MS);
    try {
      ws = new WebSocket(provider.url, { headers: provider.headers, handshakeTimeout: TEST_TIMEOUT_MS });
      ws.binaryType = 'nodebuffer';
    } catch (err) {
      finish({ ok: false, message: describeHandshakeError(err) });
      return;
    }
    ws.on('unexpected-response', (_req, res) => {
      finish({ ok: false, message: describeHandshakeError(new Error(`Unexpected server response: ${res.statusCode}`)) });
    });
    ws.on('open', () => {
      const init = provider.onOpen();
      for (const frame of init.frames) sendFrame(ws, frame);
      if (kind === 'tts' && init.ready) {
        for (const frame of provider.encodeText(PREVIEW_TEXT)) sendFrame(ws, frame);
        for (const frame of provider.encodeEnd()) sendFrame(ws, frame);
      }
    });
    ws.on('message', (data, isBinary) => {
      for (const event of provider.decode(data, isBinary)) {
        if (event.type === 'send') {
          for (const frame of event.frames) sendFrame(ws, frame);
        } else if (event.type === 'error') {
          finish({ ok: false, message: event.message });
        } else if (event.type === 'ready') {
          if (kind === 'asr') {
            finish({ ok: true, message: '连接成功，鉴权通过。' });
          } else {
            for (const frame of provider.encodeText(PREVIEW_TEXT)) sendFrame(ws, frame);
            for (const frame of provider.encodeEnd()) sendFrame(ws, frame);
          }
        } else if (event.type === 'ack' && kind === 'asr') {
          finish({ ok: true, message: '连接成功，鉴权通过。' });
        } else if (event.type === 'audio') {
          audio.push(event.audio);
        } else if (event.type === 'end' && kind === 'tts') {
          const merged = Buffer.concat(audio);
          if (!merged.length) finish({ ok: false, message: '连接成功，但没有收到试听音频。' });
          else finish({ ok: true, message: '连接成功，已生成试听音频。', audioBase64: merged.toString('base64'), mime: 'audio/mpeg' });
        }
      }
    });
    ws.on('error', (err) => finish({ ok: false, message: describeHandshakeError(err) }));
    ws.on('close', () => {
      if (kind === 'tts' && audio.length) {
        finish({ ok: true, message: '连接成功，已生成试听音频。', audioBase64: Buffer.concat(audio).toString('base64'), mime: 'audio/mpeg' });
      } else {
        finish({ ok: false, message: '上游关闭了连接，未确认鉴权。' });
      }
    });
  });
}
