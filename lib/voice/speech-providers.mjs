/**
 * Realtime speech provider abstraction.
 *
 * Three wire protocols, deliberately kept separate:
 * - gateway   : the server-side AI Gateway in front of Doubao (system default).
 *               Header `X-Api-Key`; ASR config is a JSON text frame, audio is a
 *               12-byte-header binary frame without compression; TTS is JSON text.
 * - volcengine: official Doubao speech (openspeech.bytedance.com).
 *               Header auth (`X-Api-Key`, or `X-Api-App-Key` + `X-Api-Access-Key`)
 *               plus `X-Api-Resource-Id`; binary frames with a 4-byte header.
 * - tencent   : Tencent Cloud realtime ASR / streaming TTS.
 *               URL signature (HMAC-SHA1 over sorted query, SecretKey);
 *               ASR audio is raw binary PCM, control/results are JSON text;
 *               TTS sends JSON actions and receives binary audio.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

export const OFFICIAL_ENDPOINTS = {
  volcengine: {
    asr: 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel',
    tts: 'wss://openspeech.bytedance.com/api/v3/tts/bidirection',
  },
  tencent: {
    asr: 'wss://asr.cloud.tencent.com/asr/v2',
    tts: 'wss://tts.cloud.tencent.com/stream_wsv2',
  },
};

export const SPEECH_PRESETS = {
  asr: {
    volcengine: {
      models: [
        { id: 'volc.seedasr.sauc.duration', label: '豆包流式语音识别模型2.0（小时版）' },
        { id: 'volc.seedasr.sauc.concurrent', label: '豆包流式语音识别模型2.0（并发版）' },
        { id: 'volc.bigasr.sauc.duration', label: '豆包流式语音识别模型1.0（小时版）' },
        { id: 'volc.bigasr.sauc.concurrent', label: '豆包流式语音识别模型1.0（并发版）' },
      ],
      voices: [],
    },
    tencent: {
      models: [
        { id: '16k_zh', label: '16k_zh 中文通用' },
        { id: '16k_zh_en', label: '16k_zh_en 中英大模型' },
        { id: '16k_zh_large', label: '16k_zh_large 普方英大模型' },
      ],
      voices: [],
    },
  },
  tts: {
    volcengine: {
      models: [
        { id: 'seed-tts-2.0', label: '豆包语音合成大模型2.0' },
        { id: 'seed-icl-2.0', label: '豆包声音复刻大模型2.0' },
      ],
      voices: [
        { id: 'zh_female_vv_uranus_bigtts', label: 'zh_female_vv_uranus_bigtts（系统同款）' },
      ],
    },
    tencent: {
      models: [],
      voices: [
        { id: '101001', label: '101001 智瑜（精品）' },
        { id: '101004', label: '101004 智云（精品）' },
        { id: '501000', label: '501000 大模型音色' },
      ],
    },
  },
};

const GATEWAY_TTS_SPEAKER = 'zh_female_vv_uranus_bigtts';

function buf(data) {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return Buffer.from(String(data ?? ''), 'utf8');
}

function tryJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Gateway (system default) dialect: identical bytes to the old proxy. */
/* ------------------------------------------------------------------ */

export function encodeGatewayAudioFrame(seq, audio) {
  if (!seq) throw new Error('audio sequence must not be 0');
  const flags = seq < 0 ? 0x03 : 0x01;
  const frame = Buffer.alloc(12 + audio.length);
  frame[0] = 0x11;
  frame[1] = 0x20 | flags;
  frame[2] = 0x00;
  frame[3] = 0x00;
  frame.writeUInt32BE(seq >>> 0, 4);
  frame.writeUInt32BE(audio.length, 8);
  audio.copy(frame, 12);
  return frame;
}

export function gatewayTtsSessionRequest(speaker = GATEWAY_TTS_SPEAKER) {
  return {
    user: { uid: 'eva-voice' },
    namespace: 'BidirectionalTTS',
    req_params: {
      speaker,
      audio_params: { format: 'mp3', sample_rate: 24_000, enable_timestamp: true },
    },
  };
}

function gatewayAsrConfig() {
  return {
    user: { uid: 'eva-voice' },
    audio: { format: 'pcm', sample_rate: 16_000, bits: 16, channel: 1, codec: 'raw' },
    request: { model_name: 'bigmodel', enable_punc: true },
  };
}

function withModelId(rawUrl, model) {
  if (!model) return rawUrl;
  try {
    const url = new URL(rawUrl);
    url.searchParams.set('model_id', model);
    return url.toString();
  } catch {
    return rawUrl;
  }
}

export class GatewayAsrProvider {
  constructor({ url, key, model }) {
    this.id = 'gateway';
    this.kind = 'asr';
    this.url = withModelId(url, model);
    this.headers = { 'X-Api-Key': key };
    this.seq = 1;
  }

  onOpen() {
    return { frames: [{ binary: false, data: JSON.stringify(gatewayAsrConfig()) }], ready: false };
  }

  encodeAudio(pcm) {
    this.seq += 1;
    return { binary: true, data: encodeGatewayAudioFrame(this.seq, buf(pcm)) };
  }

  encodeEnd() {
    return { binary: false, data: JSON.stringify({ is_last_package: 1 }) };
  }

  decode(data, isBinary) {
    if (isBinary) return [];
    const resp = tryJson(buf(data).toString('utf8'));
    if (!resp) return [];
    const events = [{ type: 'ack' }];
    const done = Boolean(resp.is_last_package) || Boolean(resp.code && resp.code !== 0);
    if (done && !resp.payload_msg) {
      events.push({ type: 'final', text: '', raw: resp });
      return events;
    }
    let text = '';
    if (resp.payload_msg) {
      try {
        const payload = typeof resp.payload_msg === 'string' ? JSON.parse(resp.payload_msg) : resp.payload_msg;
        if (payload?.error) events.push({ type: 'error', message: String(payload.error) });
        text = payload?.result?.text ?? '';
      } catch { /* ignore */ }
    }
    if (text || done) events.push({ type: done ? 'final' : 'partial', text, code: resp.code });
    return events;
  }
}

export class GatewayTtsProvider {
  constructor({ url, key, model, voice }) {
    this.id = 'gateway';
    this.kind = 'tts';
    this.url = withModelId(url, model);
    this.headers = { 'X-Api-Key': key };
    this.voice = voice || GATEWAY_TTS_SPEAKER;
  }

  onOpen() {
    return { frames: [{ binary: false, data: JSON.stringify(gatewayTtsSessionRequest(this.voice)) }], ready: true };
  }

  encodeText(text) {
    return [{ binary: false, data: text }];
  }

  encodeEnd() {
    return [{ binary: false, data: JSON.stringify({ type: 'end' }) }];
  }

  decode(data, isBinary) {
    if (isBinary) {
      const audio = buf(data);
      return audio.length ? [{ type: 'audio', audio }] : [];
    }
    const resp = tryJson(buf(data).toString('utf8'));
    if (!resp) return [];
    const events = [];
    const b64 = resp.data || (typeof resp.payload === 'string' ? null : resp.payload?.data);
    if (typeof b64 === 'string' && b64) {
      try {
        const audio = Buffer.from(b64, 'base64');
        if (audio.length) events.push({ type: 'audio', audio });
      } catch { /* ignore */ }
    }
    if (typeof resp.payload === 'string' && resp.payload && (resp.event === 352 || resp.type === 2)) {
      try {
        const audio = Buffer.from(resp.payload, 'base64');
        if (audio.length) events.push({ type: 'audio', audio });
      } catch { /* ignore */ }
    }
    const terminal = resp.type === 'end' || resp.is_last_package || resp.code === 20000000 || resp.event === 152 || resp.event === 153;
    if (terminal) events.push({ type: 'end' });
    if (resp.code > 0 && resp.code !== 200 && resp.code !== 20000000) {
      events.push({ type: 'error', message: resp.message || resp.msg || `TTS code ${resp.code}` });
    }
    return events;
  }
}

/* ------------------------------------------------------------------ */
/* Official Doubao (volcengine) binary protocol                         */
/* ------------------------------------------------------------------ */

const VOLC_FULL_CLIENT = 0b0001;
const VOLC_AUDIO_ONLY_CLIENT = 0b0010;
const VOLC_FULL_SERVER = 0b1001;
const VOLC_AUDIO_ONLY_SERVER = 0b1011;
const VOLC_ERROR = 0b1111;
const FLAG_POS_SEQ = 0b0001;
const FLAG_NEG_SEQ = 0b0011;
const FLAG_WITH_EVENT = 0b0100;
const SER_JSON = 0b0001;
const COMP_GZIP = 0b0001;

function volcHeader(type, flags, serialization, compression) {
  return Buffer.from([0x11, (type << 4) | flags, (serialization << 4) | compression, 0x00]);
}

function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0, 0);
  return b;
}

function i32(n) {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n, 0);
  return b;
}

/** Official ASR frame: header, int32 sequence, uint32 payload size, gzip payload. */
export function encodeVolcAsrFrame({ type, flags, payload, seq }) {
  const body = gzipSync(payload);
  return Buffer.concat([volcHeader(type, flags, type === VOLC_FULL_CLIENT ? SER_JSON : 0, COMP_GZIP), i32(seq), u32(body.length), body]);
}

export function decodeVolcAsrFrame(data) {
  const b = buf(data);
  if (b.length < 4) return null;
  const headerSize = (b[0] & 0x0f) * 4;
  const type = b[1] >> 4;
  const flags = b[1] & 0x0f;
  const compression = b[2] & 0x0f;
  let offset = headerSize;
  let sequence = 0;
  let errorCode = 0;
  if (type === VOLC_ERROR) {
    errorCode = b.readUInt32BE(offset);
    offset += 4;
  } else if (flags & 0x01) {
    sequence = b.readInt32BE(offset);
    offset += 4;
  }
  if (offset + 4 > b.length) return { type, flags, sequence, errorCode, payload: null };
  const size = b.readUInt32BE(offset);
  offset += 4;
  let payload = b.subarray(offset, offset + size);
  if (compression === COMP_GZIP && payload.length) {
    try { payload = gunzipSync(payload); } catch { /* leave raw */ }
  }
  const text = payload.toString('utf8');
  return { type, flags, sequence, errorCode, payload: tryJson(text) ?? text, last: Boolean(flags & 0x02) };
}

const TTS_CONNECTION_EVENTS = new Set([1, 2, 50, 51, 52]);

/** Official bidirectional TTS frame: header (with-event), event, [session id], payload size, payload. */
export function encodeVolcTtsEvent(event, sessionId, payload) {
  const parts = [volcHeader(VOLC_FULL_CLIENT, FLAG_WITH_EVENT, SER_JSON, 0), i32(event)];
  if (!TTS_CONNECTION_EVENTS.has(event)) {
    const sid = Buffer.from(sessionId || '', 'utf8');
    parts.push(u32(sid.length), sid);
  }
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload ?? {}), 'utf8');
  parts.push(u32(body.length), body);
  return Buffer.concat(parts);
}

export function decodeVolcTtsFrame(data) {
  const b = buf(data);
  if (b.length < 4) return null;
  const headerSize = (b[0] & 0x0f) * 4;
  const type = b[1] >> 4;
  const flags = b[1] & 0x0f;
  const compression = b[2] & 0x0f;
  let offset = headerSize;
  let event = 0;
  let errorCode = 0;
  if (type === VOLC_ERROR) {
    errorCode = b.readUInt32BE(offset);
    offset += 4;
  }
  if (flags & FLAG_WITH_EVENT) {
    event = b.readInt32BE(offset);
    offset += 4;
    if (!TTS_CONNECTION_EVENTS.has(event)) {
      const sidLen = b.readUInt32BE(offset);
      offset += 4 + sidLen;
    } else if (event === 50 || event === 51 || event === 52) {
      if (offset + 4 <= b.length) {
        const cidLen = b.readUInt32BE(offset);
        offset += 4 + cidLen;
      }
    }
  } else if (flags & 0x01 && type !== VOLC_ERROR) {
    offset += 4;
  }
  let payload = Buffer.alloc(0);
  if (offset + 4 <= b.length) {
    const size = b.readUInt32BE(offset);
    offset += 4;
    payload = b.subarray(offset, offset + size);
  }
  if (compression === COMP_GZIP && payload.length) {
    try { payload = gunzipSync(payload); } catch { /* ignore */ }
  }
  return { type, flags, event, errorCode, payload };
}

function volcAuthHeaders(config, resourceId) {
  const headers = {
    'X-Api-Resource-Id': resourceId,
    'X-Api-Request-Id': randomUUID(),
    'X-Api-Connect-Id': randomUUID(),
  };
  if (config.authMode === 'appToken') {
    headers['X-Api-App-Key'] = config.appId;
    headers['X-Api-Access-Key'] = config.accessToken;
  } else {
    headers['X-Api-Key'] = config.apiKey;
  }
  return headers;
}

export class VolcengineAsrProvider {
  constructor({ url, config }) {
    this.id = 'volcengine';
    this.kind = 'asr';
    this.url = url;
    const resource = config.model || 'volc.seedasr.sauc.duration';
    this.headers = volcAuthHeaders(config, resource);
    this.seq = 1;
  }

  onOpen() {
    const payload = Buffer.from(JSON.stringify({
      user: { uid: 'eva-voice' },
      audio: { format: 'pcm', codec: 'raw', rate: 16_000, bits: 16, channel: 1 },
      request: { model_name: 'bigmodel', enable_itn: true, enable_punc: true },
    }), 'utf8');
    return {
      frames: [{ binary: true, data: encodeVolcAsrFrame({ type: VOLC_FULL_CLIENT, flags: FLAG_POS_SEQ, payload, seq: this.seq }) }],
      ready: false,
    };
  }

  encodeAudio(pcm) {
    this.seq += 1;
    return { binary: true, data: encodeVolcAsrFrame({ type: VOLC_AUDIO_ONLY_CLIENT, flags: FLAG_POS_SEQ, payload: buf(pcm), seq: this.seq }) };
  }

  encodeEnd() {
    this.seq += 1;
    return { binary: true, data: encodeVolcAsrFrame({ type: VOLC_AUDIO_ONLY_CLIENT, flags: FLAG_NEG_SEQ, payload: Buffer.alloc(0), seq: -this.seq }) };
  }

  decode(data, isBinary) {
    if (!isBinary) {
      const resp = tryJson(buf(data).toString('utf8'));
      if (resp && resp.code && resp.code !== 0) return [{ type: 'error', message: resp.message || `ASR code ${resp.code}` }];
      return [];
    }
    const frame = decodeVolcAsrFrame(data);
    if (!frame) return [];
    if (frame.type === VOLC_ERROR) {
      const detail = typeof frame.payload === 'string' ? frame.payload : JSON.stringify(frame.payload ?? {});
      return [{ type: 'error', message: `豆包语音识别错误（${frame.errorCode}）${detail ? `：${detail.slice(0, 160)}` : ''}` }];
    }
    const events = [{ type: 'ack' }];
    const payload = frame.payload && typeof frame.payload === 'object' ? frame.payload : {};
    const text = payload?.result?.text ?? '';
    if (text || frame.last) events.push({ type: frame.last ? 'final' : 'partial', text });
    return events;
  }
}

export class VolcengineTtsProvider {
  constructor({ url, config }) {
    this.id = 'volcengine';
    this.kind = 'tts';
    this.url = url;
    this.resource = config.model || 'seed-tts-2.0';
    this.voice = config.voice || GATEWAY_TTS_SPEAKER;
    this.headers = volcAuthHeaders(config, this.resource);
    this.sessionId = randomUUID();
    this.stage = 'connection';
  }

  sessionPayload(extra = {}) {
    return {
      user: { uid: 'eva-voice' },
      event: 100,
      namespace: 'BidirectionalTTS',
      req_params: {
        speaker: this.voice,
        audio_params: { format: 'mp3', sample_rate: 24_000 },
        ...extra,
      },
    };
  }

  onOpen() {
    return { frames: [{ binary: true, data: encodeVolcTtsEvent(1, '', {}) }], ready: false };
  }

  encodeText(text) {
    const payload = { user: { uid: 'eva-voice' }, event: 200, namespace: 'BidirectionalTTS', req_params: { text } };
    return [{ binary: true, data: encodeVolcTtsEvent(200, this.sessionId, payload) }];
  }

  encodeEnd() {
    return [{ binary: true, data: encodeVolcTtsEvent(102, this.sessionId, {}) }];
  }

  decode(data, isBinary) {
    if (!isBinary) return [];
    const frame = decodeVolcTtsFrame(data);
    if (!frame) return [];
    if (frame.type === VOLC_ERROR) {
      const detail = frame.payload.toString('utf8');
      return [{ type: 'error', message: `豆包语音合成错误（${frame.errorCode}）${detail ? `：${detail.slice(0, 160)}` : ''}` }];
    }
    if (frame.event === 50) {
      this.stage = 'session';
      return [{ type: 'send', frames: [{ binary: true, data: encodeVolcTtsEvent(100, this.sessionId, this.sessionPayload()) }] }];
    }
    if (frame.event === 150) return [{ type: 'ready' }];
    if (frame.event === 51 || frame.event === 153) {
      const detail = frame.payload.toString('utf8');
      return [{ type: 'error', message: `豆包语音合成失败${detail ? `：${detail.slice(0, 160)}` : ''}` }];
    }
    if (frame.event === 352 || (frame.type === VOLC_AUDIO_ONLY_SERVER && frame.payload.length && frame.event !== 350 && frame.event !== 351)) {
      return frame.payload.length ? [{ type: 'audio', audio: Buffer.from(frame.payload) }] : [];
    }
    if (frame.event === 152) {
      return [{ type: 'send', frames: [{ binary: true, data: encodeVolcTtsEvent(2, '', {}) }] }, { type: 'end' }];
    }
    return [];
  }
}

/* ------------------------------------------------------------------ */
/* Tencent Cloud: URL signature                                         */
/* ------------------------------------------------------------------ */

function sortedQuery(params) {
  return Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&');
}

function encodedQuery(params) {
  return Object.keys(params)
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(params[key])}`)
    .join('&');
}

function hmacSha1Base64(text, secret) {
  return createHmac('sha1', secret).update(text, 'utf8').digest('base64');
}

function splitEndpoint(endpoint) {
  const url = new URL(endpoint);
  const path = url.pathname.replace(/\/+$/, '');
  return { host: url.host, path };
}

/** Tencent realtime ASR: signature source is `host/path/<appid>?sorted params` (no method). */
export function buildTencentAsrUrl({ endpoint, config, now = Math.floor(Date.now() / 1000), voiceId = randomUUID(), nonce = Math.floor(Math.random() * 1e9) }) {
  const { host, path } = splitEndpoint(endpoint || OFFICIAL_ENDPOINTS.tencent.asr);
  const basePath = path.endsWith(`/${config.appId}`) ? path : `${path}/${config.appId}`;
  const params = {
    secretid: config.secretId,
    timestamp: String(now),
    expired: String(now + 3600),
    nonce: String(nonce),
    engine_model_type: config.model || '16k_zh',
    voice_id: voiceId,
    voice_format: '1',
  };
  const signature = hmacSha1Base64(`${host}${basePath}?${sortedQuery(params)}`, config.secretKey);
  return `wss://${host}${basePath}?${encodedQuery(params)}&signature=${encodeURIComponent(signature)}`;
}

/** Tencent streaming TTS: signature source is `GET` + `host/path?sorted params`. */
export function buildTencentTtsUrl({ endpoint, config, now = Math.floor(Date.now() / 1000), sessionId = randomUUID() }) {
  const { host, path } = splitEndpoint(endpoint || OFFICIAL_ENDPOINTS.tencent.tts);
  const params = {
    Action: 'TextToStreamAudioWSv2',
    AppId: String(config.appId),
    SecretId: config.secretId,
    Timestamp: String(now),
    Expired: String(now + 3600),
    SessionId: sessionId,
    Codec: 'mp3',
    SampleRate: '24000',
  };
  if (config.voice) params.VoiceType = String(config.voice);
  const signature = hmacSha1Base64(`GET${host}${path}?${sortedQuery(params)}`, config.secretKey);
  return { url: `wss://${host}${path}?${encodedQuery(params)}&Signature=${encodeURIComponent(signature)}`, sessionId };
}

export class TencentAsrProvider {
  constructor({ url, config }) {
    this.id = 'tencent';
    this.kind = 'asr';
    this.url = buildTencentAsrUrl({ endpoint: url, config });
    this.headers = {};
  }

  onOpen() {
    return { frames: [], ready: false };
  }

  encodeAudio(pcm) {
    return { binary: true, data: buf(pcm) };
  }

  encodeEnd() {
    return { binary: false, data: JSON.stringify({ type: 'end' }) };
  }

  decode(data, isBinary) {
    if (isBinary) return [];
    const resp = tryJson(buf(data).toString('utf8'));
    if (!resp) return [];
    if (resp.code && resp.code !== 0) {
      return [{ type: 'error', message: tencentErrorMessage(resp.code, resp.message) }];
    }
    const events = [{ type: 'ack' }];
    const text = resp.result?.voice_text_str ?? '';
    const done = resp.final === 1;
    if (text || done) events.push({ type: done ? 'final' : 'partial', text });
    return events;
  }
}

export class TencentTtsProvider {
  constructor({ url, config }) {
    this.id = 'tencent';
    this.kind = 'tts';
    const built = buildTencentTtsUrl({ endpoint: url, config });
    this.url = built.url;
    this.sessionId = built.sessionId;
    this.headers = {};
  }

  onOpen() {
    return { frames: [], ready: false };
  }

  encodeText(text) {
    return [{ binary: false, data: JSON.stringify({ session_id: this.sessionId, message_id: randomUUID(), action: 'ACTION_SYNTHESIS', data: text }) }];
  }

  encodeEnd() {
    return [{ binary: false, data: JSON.stringify({ session_id: this.sessionId, message_id: randomUUID(), action: 'ACTION_COMPLETE', data: '' }) }];
  }

  decode(data, isBinary) {
    if (isBinary) {
      const audio = buf(data);
      return audio.length ? [{ type: 'audio', audio }] : [];
    }
    const resp = tryJson(buf(data).toString('utf8'));
    if (!resp) return [];
    if (resp.code && resp.code !== 0) return [{ type: 'error', message: tencentErrorMessage(resp.code, resp.message) }];
    if (resp.final === 1) return [{ type: 'end' }];
    if (resp.ready === 1) return [{ type: 'ready' }];
    return [];
  }
}

export function tencentErrorMessage(code, message) {
  const known = {
    4002: '鉴权失败',
    4003: '服务未开通',
    4004: '资源包耗尽',
    4005: '账户欠费',
    4006: '并发超限',
  };
  const label = known[code] || '腾讯云语音错误';
  return `${label}（${code}）${message ? `：${String(message).slice(0, 160)}` : ''}`;
}

/* ------------------------------------------------------------------ */
/* Factory                                                              */
/* ------------------------------------------------------------------ */

/**
 * target: { dialect: 'gateway'|'volcengine'|'tencent', url, key?, model?, config? }
 * `config` is the user's saved speech profile (credentials live only server-side).
 */
export function createRealtimeAsrProvider(target) {
  if (target.dialect === 'volcengine') return new VolcengineAsrProvider({ url: target.url, config: target.config || {} });
  if (target.dialect === 'tencent') return new TencentAsrProvider({ url: target.url, config: target.config || {} });
  return new GatewayAsrProvider({ url: target.url, key: target.key, model: target.model });
}

export function createRealtimeTtsProvider(target) {
  if (target.dialect === 'volcengine') return new VolcengineTtsProvider({ url: target.url, config: target.config || {} });
  if (target.dialect === 'tencent') return new TencentTtsProvider({ url: target.url, config: target.config || {} });
  return new GatewayTtsProvider({ url: target.url, key: target.key, model: target.model, voice: target.voice });
}
