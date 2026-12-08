/** Voice WS proxy. Upstream URLs must be set via VOICE_ASR_WS_URL / VOICE_TTS_WS_URL; empty means voice routes are unavailable. */
/**
 * Server-side WebSocket proxies for Volcengine ASR / TTS via AI Gateway.
 * Browser never sees API keys (VOICE_API_KEY / LLM_API_KEY). Protocol matches Downloads/v2t-main.go & t2v-main.go.
 */
import { WebSocketServer, WebSocket } from 'ws';
import { createHmac, timingSafeEqual } from 'node:crypto';
import postgres from 'postgres';

const ADMIN_COOKIE = 'fri_admin_session';
const APP_COOKIE = 'fri_app_session';

function cookieFromHeader(header, name) {
  return String(header || '')
    .split(';')
    .map((item) => item.trim())
    .find((item) => item.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

function safeEqual(leftValue, rightValue) {
  const left = Buffer.from(leftValue);
  const right = Buffer.from(rightValue);
  return left.length === right.length && timingSafeEqual(left, right);
}

function adminSecret() {
  const value = process.env.ADMIN_SESSION_SECRET;
  if (value && value.length >= 24) return value;
  const password = process.env.ADMIN_PASSWD && process.env.ADMIN_PASSWD.length > 0 ? process.env.ADMIN_PASSWD : 'admin-passwd-unset';
  return createHmac('sha256', 'eva-admin-session-v1').update(password).digest('hex');
}

function isAdminCookie(header) {
  const value = cookieFromHeader(header, ADMIN_COOKIE);
  if (!value) return false;
  const [role, expiresAt, signature] = value.split('.');
  if (role !== 'admin' || !expiresAt || !signature || Number(expiresAt) < Math.floor(Date.now() / 1000)) return false;
  const payload = `${role}.${expiresAt}`;
  try {
    const expected = createHmac('sha256', adminSecret()).update(payload).digest('base64url');
    return safeEqual(signature, expected);
  } catch {
    return false;
  }
}

function registeredUsername(header) {
  const value = cookieFromHeader(header, APP_COOKIE);
  if (!value) return '';
  const parts = value.split('.');
  if (parts.length !== 4 && parts.length !== 5) return '';
  const [role, encodedUsername, expiresAt] = parts;
  const signature = parts.at(-1);
  if (role !== 'user' || !encodedUsername || !/^\d+$/.test(expiresAt) || !signature) return '';
  if (Number(expiresAt) <= Math.floor(Date.now() / 1000)) return '';
  const secret = process.env.APP_SESSION_SECRET || process.env.ADMIN_SESSION_SECRET;
  if (!secret || secret.length < 24) return '';
  const payload = parts.slice(0, -1).join('.');
  try {
    const expected = createHmac('sha256', secret).update(payload).digest('base64url');
    if (!safeEqual(signature, expected)) return '';
    return Buffer.from(encodedUsername, 'base64url').toString().trim();
  } catch {
    return '';
  }
}

/** Voice ASR/TTS uses the system gateway key. Guests cannot start it. */
export function voiceCallerAllowed(cookieHeader) {
  return voiceCaller(cookieHeader).allowed;
}

export function voiceCaller(cookieHeader) {
  if (isAdminCookie(cookieHeader)) {
    return { allowed: true, admin: true, username: registeredUsername(cookieHeader) };
  }
  const username = registeredUsername(cookieHeader);
  if (username) return { allowed: true, admin: false, username };
  return { allowed: false, admin: false, username: '' };
}

const VOICE_ASR_MAX_MS = 60_000;
const VOICE_TTS_MAX_CHARS = 900;
const VOICE_STARTS_PER_MINUTE = 30;
const voiceSlots = new Map();
let voiceDb;

function voiceSlot(key) {
  let slot = voiceSlots.get(key);
  if (!slot) {
    slot = { asr: 0, tts: 0, starts: [] };
    voiceSlots.set(key, slot);
  }
  return slot;
}

function shanghaiDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function systemDailyLimit(quotaLimit, unlimited) {
  if (unlimited) return null;
  if (quotaLimit == null || Number(quotaLimit) === 100) return 10;
  return Math.max(1, Math.floor(Number(quotaLimit)));
}

function getVoiceDb() {
  if (voiceDb) return voiceDb;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) return null;
  voiceDb = postgres(connectionString, { max: 2, idle_timeout: 20, connect_timeout: 10, onnotice: () => undefined });
  return voiceDb;
}

/** Registered users who already used today's system-AI asks cannot open ASR, unless they use their own model. */
async function systemAskExhausted(username) {
  const db = getVoiceDb();
  if (!db) return { blocked: true, message: '语音服务暂时不可用。' };
  const keyName = username.trim().toLowerCase();
  try {
    const rows = await db`
      SELECT quota_limit, unlimited, disabled_at, llm_base_url, llm_model, llm_api_key
      FROM app_users WHERE username_key = ${keyName} LIMIT 1
    `;
    const row = rows[0];
    if (row?.disabled_at) return { blocked: true, message: '该账号已停用，如需恢复请联系管理员。' };
    const own = Boolean(String(row?.llm_base_url || '').trim() && String(row?.llm_model || '').trim() && String(row?.llm_api_key || '').trim());
    if (own) return { blocked: false };
    const unlimitedNames = new Set(String(process.env.UNLIMITED_TOKEN_USERS || '').split(',').map((item) => item.trim().toLowerCase()).filter(Boolean));
    const unlimited = Boolean(row?.unlimited) || unlimitedNames.has(keyName);
    const limit = systemDailyLimit(row?.quota_limit, unlimited);
    if (limit == null) return { blocked: false };
    const subject = `user-system:${keyName}:${shanghaiDate()}`;
    const counts = await db`SELECT count FROM ask_counters WHERE subject_key = ${subject} LIMIT 1`;
    const count = Number(counts[0]?.count ?? 0);
    if (count >= limit) {
      return { blocked: true, message: '今天使用系统配置 AI 的次数已用完。若已配置自己的模型，可改用自己的接口。' };
    }
    return { blocked: false };
  } catch {
    return { blocked: true, message: '语音服务暂时不可用。' };
  }
}

export async function admitVoiceConnection(caller, kind) {
  if (!caller?.allowed) return { ok: false, message: '注册或登录后才能使用 AI。' };
  if (caller.admin) return { ok: true, release() {} };
  const key = `user:${String(caller.username || '').trim().toLowerCase()}`;
  const slot = voiceSlot(key);
  const now = Date.now();
  slot.starts = slot.starts.filter((at) => now - at < 60_000);
  if (slot.starts.length >= VOICE_STARTS_PER_MINUTE) {
    return { ok: false, message: '语音请求过于频繁，请稍后再试。' };
  }
  if (kind === 'asr' && slot.asr >= 1) return { ok: false, message: '已有语音识别在进行，请稍后再试。' };
  if (kind === 'tts' && slot.tts >= 1) return { ok: false, message: '已有语音播报在进行，请稍后再试。' };
  if (kind === 'asr') slot.asr += 1;
  else slot.tts += 1;
  slot.starts.push(now);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    if (kind === 'asr') slot.asr = Math.max(0, slot.asr - 1);
    else slot.tts = Math.max(0, slot.tts - 1);
  };
  if (kind === 'asr') {
    const quota = await systemAskExhausted(caller.username);
    if (quota.blocked) {
      release();
      slot.starts.pop();
      return { ok: false, message: quota.message };
    }
  }
  return { ok: true, release };
}

export function clipVoiceTtsText(text, used, admin) {
  const incoming = String(text || '');
  if (admin) return { text: incoming, used: used + Array.from(incoming).length };
  const chars = Array.from(incoming);
  const room = Math.max(0, VOICE_TTS_MAX_CHARS - used);
  const kept = chars.slice(0, room).join('');
  return { text: kept, used: used + Array.from(kept).length };
}

const DEFAULT_ASR =
  '';
const DEFAULT_TTS =
  '';

const ASR_SAMPLE_RATE = 16_000;
const ASR_BITS = 16;
const ASR_CHANNELS = 1;
const ASR_SEGMENT_MS = 200;
const TTS_SPEAKER = 'zh_female_vv_uranus_bigtts';
const TTS_NAMESPACE = 'BidirectionalTTS';
const TTS_FORMAT = 'mp3';
const TTS_SAMPLE_RATE = 24_000;

function apiKey() {
  // Prefer dedicated gateway sk from VOICE_API_KEY; fall back to LLM_API_KEY.
  return (process.env.VOICE_API_KEY ?? process.env.LLM_API_KEY ?? '').trim();
}

function asrUrl() {
  return (process.env.VOICE_ASR_WS_URL ?? '').trim() || DEFAULT_ASR;
}

function ttsUrl() {
  return (process.env.VOICE_TTS_WS_URL ?? '').trim() || DEFAULT_TTS;
}

function encodeAudioFrame(seq, audio) {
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

function sendJson(ws, value) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(value));
}

function attachAsr(wss) {
  wss.on('connection', (client) => {
    const caller = client.voiceCaller || { admin: false };
    const release = typeof client.voiceRelease === 'function' ? client.voiceRelease : () => {};
    client.on('close', release);
    if (!caller.admin) {
      const timer = setTimeout(() => {
        sendJson(client, { type: 'error', message: '单次语音识别最长 60 秒。' });
        try { client.close(); } catch { /* ignore */ }
      }, VOICE_ASR_MAX_MS);
      client.on('close', () => clearTimeout(timer));
    }
    const key = apiKey();
    if (!key) {
      sendJson(client, { type: 'error', message: 'VOICE_API_KEY / LLM_API_KEY 未配置' });
      client.close();
      return;
    }

    let upstream;
    let seq = 1;
    let closed = false;
    const pcmQueue = [];
    let configAcked = false;

    const flushPcm = () => {
      if (!configAcked || !upstream || upstream.readyState !== WebSocket.OPEN) return;
      while (pcmQueue.length) {
        const chunk = pcmQueue.shift();
        seq += 1;
        try {
          upstream.send(encodeAudioFrame(seq, chunk));
        } catch (err) {
          sendJson(client, { type: 'error', message: err instanceof Error ? err.message : '发送音频失败' });
          return;
        }
      }
    };

    try {
      upstream = new WebSocket(asrUrl(), {
        headers: { 'X-Api-Key': key },
        handshakeTimeout: 15_000,
      });
    } catch (err) {
      sendJson(client, { type: 'error', message: err instanceof Error ? err.message : 'ASR 连接失败' });
      client.close();
      return;
    }

    upstream.on('open', () => {
      const config = {
        user: { uid: 'eva-voice' },
        audio: {
          format: 'pcm',
          sample_rate: ASR_SAMPLE_RATE,
          bits: ASR_BITS,
          channel: ASR_CHANNELS,
          codec: 'raw',
        },
        request: {
          model_name: 'bigmodel',
          enable_punc: true,
        },
      };
      upstream.send(JSON.stringify(config));
    });

    upstream.on('message', (data, isBinary) => {
      if (isBinary) return;
      const body = typeof data === 'string' ? data : data.toString('utf8');
      let resp;
      try {
        resp = JSON.parse(body);
      } catch {
        return;
      }
      if (!configAcked) {
        configAcked = true;
        sendJson(client, { type: 'ready' });
        flushPcm();
        if (resp.is_last_package || (resp.code && resp.code !== 0)) {
          sendJson(client, { type: 'final', text: '', raw: resp });
          return;
        }
      }
      let text = '';
      if (resp.payload_msg) {
        try {
          const payload = typeof resp.payload_msg === 'string'
            ? JSON.parse(resp.payload_msg)
            : resp.payload_msg;
          if (payload?.error) {
            sendJson(client, { type: 'error', message: String(payload.error) });
          }
          text = payload?.result?.text ?? '';
        } catch {
          /* ignore */
        }
      }
      const done = Boolean(resp.is_last_package) || (resp.code && resp.code !== 0);
      if (text || done) {
        sendJson(client, { type: done ? 'final' : 'partial', text, code: resp.code });
      }
      if (done) {
        closed = true;
        try { client.close(); } catch { /* ignore */ }
        try { upstream.close(); } catch { /* ignore */ }
      }
    });

    upstream.on('error', (err) => {
      sendJson(client, { type: 'error', message: err.message || 'ASR 上游错误' });
    });

    upstream.on('close', () => {
      if (!closed) {
        closed = true;
        try { client.close(); } catch { /* ignore */ }
      }
    });

    client.on('message', (data, isBinary) => {
      if (closed) return;
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        if (!buf.length) return;
        pcmQueue.push(buf);
        flushPcm();
        return;
      }
      const raw = typeof data === 'string' ? data : data.toString('utf8');
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (msg.action === 'stop' || msg.is_last_package) {
        const finish = () => {
          if (!upstream || upstream.readyState !== WebSocket.OPEN) return;
          flushPcm();
          upstream.send(JSON.stringify({ is_last_package: 1 }));
        };
        if (!configAcked) {
          const wait = setInterval(() => {
            if (configAcked || closed) {
              clearInterval(wait);
              if (!closed) finish();
            }
          }, 20);
          setTimeout(() => clearInterval(wait), 10_000);
        } else {
          finish();
        }
      }
    });

    client.on('close', () => {
      closed = true;
      try { upstream?.close(); } catch { /* ignore */ }
    });
  });
}

// Do not rewrite Eva to "Eevah" or "ee vuh": this voice speaks that final h.
// Spoken copy uses Eeva (/ˈiːvə/) for the standalone brand only.
export function ttsSessionRequest() {
  return {
    user: { uid: 'eva-voice' },
    namespace: TTS_NAMESPACE,
    req_params: {
      speaker: TTS_SPEAKER,
      audio_params: { format: TTS_FORMAT, sample_rate: TTS_SAMPLE_RATE, enable_timestamp: true },
    },
  };
}

function attachTts(wss) {
  wss.on('connection', (client) => {
    const caller = client.voiceCaller || { admin: false };
    const release = typeof client.voiceRelease === 'function' ? client.voiceRelease : () => {};
    client.on('close', release);
    let ttsChars = 0;
    const key = apiKey();
    if (!key) {
      sendJson(client, { type: 'error', message: 'VOICE_API_KEY / LLM_API_KEY 未配置' });
      client.close();
      return;
    }

    let upstream;
    let sessionReady = false;
    const pending = [];
    let closed = false;

    const flushPending = () => {
      if (!sessionReady || !upstream || upstream.readyState !== WebSocket.OPEN) return;
      while (pending.length) {
        const item = pending.shift();
        upstream.send(item);
      }
    };

    try {
      upstream = new WebSocket(ttsUrl(), {
        headers: { 'X-Api-Key': key },
        handshakeTimeout: 15_000,
      });
      upstream.binaryType = 'nodebuffer';
    } catch (err) {
      sendJson(client, { type: 'error', message: err instanceof Error ? err.message : 'TTS 连接失败' });
      client.close();
      return;
    }

    upstream.on('open', () => {
      const first = ttsSessionRequest();
      upstream.send(JSON.stringify(first));
      sessionReady = true;
      sendJson(client, { type: 'ready' });
      flushPending();
    });

    upstream.on('message', (data, isBinary) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        if (client.readyState === WebSocket.OPEN && buf.length) client.send(buf);
        return;
      }
      const body = typeof data === 'string' ? data : data.toString('utf8');
      let resp;
      try {
        resp = JSON.parse(body);
      } catch {
        return;
      }
      // Audio may arrive as base64 in text frames.
      const b64 = resp.data || (typeof resp.payload === 'string' ? null : resp.payload?.data);
      if (typeof b64 === 'string' && b64) {
        try {
          const audio = Buffer.from(b64, 'base64');
          if (client.readyState === WebSocket.OPEN && audio.length) client.send(audio);
        } catch { /* ignore */ }
      }
      if (typeof resp.payload === 'string' && resp.payload && (resp.event === 352 || resp.type === 2)) {
        try {
          const audio = Buffer.from(resp.payload, 'base64');
          if (client.readyState === WebSocket.OPEN && audio.length) client.send(audio);
        } catch { /* ignore */ }
      }
      const terminal =
        resp.type === 'end' ||
        resp.is_last_package ||
        resp.code === 20000000 ||
        resp.event === 152 ||
        resp.event === 153;
      if (terminal) {
        sendJson(client, { type: 'end' });
        closed = true;
        try { client.close(); } catch { /* ignore */ }
        try { upstream.close(); } catch { /* ignore */ }
      }
      if (resp.code > 0 && resp.code !== 200 && resp.code !== 20000000) {
        sendJson(client, { type: 'error', message: resp.message || resp.msg || `TTS code ${resp.code}` });
      }
    });

    upstream.on('error', (err) => {
      sendJson(client, { type: 'error', message: err.message || 'TTS 上游错误' });
    });

    upstream.on('close', () => {
      if (!closed) {
        closed = true;
        sendJson(client, { type: 'end' });
        try { client.close(); } catch { /* ignore */ }
      }
    });

    client.on('message', (data, isBinary) => {
      if (closed) return;
      if (isBinary) return;
      const raw = typeof data === 'string' ? data : data.toString('utf8');
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        // Treat plain text as a TTS chunk.
        const clipped = clipVoiceTtsText(raw, ttsChars, Boolean(caller.admin));
        ttsChars = clipped.used;
        if (clipped.text) pending.push(clipped.text);
        flushPending();
        return;
      }
      if (msg.type === 'end' || msg.action === 'end') {
        pending.push(JSON.stringify({ type: 'end' }));
        flushPending();
        return;
      }
      if (typeof msg.text === 'string' && msg.text) {
        const clipped = clipVoiceTtsText(msg.text, ttsChars, Boolean(caller.admin));
        ttsChars = clipped.used;
        if (clipped.text) pending.push(clipped.text);
        flushPending();
      }
    });

    client.on('close', () => {
      closed = true;
      try { upstream?.close(); } catch { /* ignore */ }
    });
  });
}

/**
 * Attach /api/voice/asr and /api/voice/tts upgrade handlers to an http.Server.
 */
export function attachVoiceWebSockets(server) {
  const asrWss = new WebSocketServer({ noServer: true });
  const ttsWss = new WebSocketServer({ noServer: true });
  attachAsr(asrWss);
  attachTts(ttsWss);

  server.on('upgrade', (req, socket, head) => {
    const host = req.headers.host || 'localhost';
    let pathname = '/';
    try {
      pathname = new URL(req.url || '/', `http://${host}`).pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname === '/api/voice/asr' || pathname === '/api/voice/tts') {
      const wss = pathname === '/api/voice/asr' ? asrWss : ttsWss;
      wss.handleUpgrade(req, socket, head, (ws) => {
        const caller = voiceCaller(req.headers.cookie);
        if (!caller.allowed) {
          sendJson(ws, { type: 'error', message: '注册或登录后才能使用 AI。' });
          ws.close();
          return;
        }
        const kind = pathname === '/api/voice/asr' ? 'asr' : 'tts';
        const early = [];
        const hold = (data, isBinary) => { early.push([data, isBinary]); };
        ws.on('message', hold);
        void admitVoiceConnection(caller, kind).then((gate) => {
          ws.off('message', hold);
          if (!gate.ok) {
            sendJson(ws, { type: 'error', message: gate.message });
            ws.close();
            return;
          }
          if (ws.readyState !== WebSocket.OPEN) {
            gate.release();
            return;
          }
          ws.voiceCaller = caller;
          ws.voiceRelease = gate.release;
          wss.emit('connection', ws, req);
          for (const [data, isBinary] of early) ws.emit('message', data, isBinary);
        }).catch(() => {
          ws.off('message', hold);
          sendJson(ws, { type: 'error', message: '语音服务暂时不可用。' });
          ws.close();
        });
      });
      return;
    }
    // Let Next / other handlers deal with unknown upgrades (or drop).
  });

  return { asrWss, ttsWss };
}

export const voiceDefaults = {
  asrUrl: DEFAULT_ASR,
  ttsUrl: DEFAULT_TTS,
  asrSampleRate: ASR_SAMPLE_RATE,
  asrSegmentMs: ASR_SEGMENT_MS,
  ttsSpeaker: TTS_SPEAKER,
  ttsSampleRate: TTS_SAMPLE_RATE,
};
