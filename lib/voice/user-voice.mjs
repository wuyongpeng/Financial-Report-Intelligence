/**
 * Per-user speech model settings (ASR / TTS).
 * A user who has not saved anything keeps the server env upstreams:
 * VOICE_ASR_WS_URL / VOICE_TTS_WS_URL and VOICE_API_KEY (falls back to LLM_API_KEY).
 * The AI Gateway picks the speech model from the `model_id` query parameter
 * (see Downloads/v2t-main.go & t2v-main.go), so a saved model name overrides `model_id`.
 */
import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import postgres from 'postgres';

export const SYSTEM_VOICE_ASR_MODEL = 'volc-asr-v2';
export const SYSTEM_VOICE_TTS_MODEL = 'seed-tts-2.0';

const MASK_RE = /^[*•●·\s]+$/;

export class VoiceConfigError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

let voiceSettingsDb;
export function voiceDb() {
  if (voiceSettingsDb) return voiceSettingsDb;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) return null;
  voiceSettingsDb = postgres(connectionString, { max: 2, idle_timeout: 20, connect_timeout: 10, onnotice: () => undefined });
  return voiceSettingsDb;
}

let columnsReady;
/** Additive; mirrors lib/backend-schema.ts so the WS proxy works even before a Next route ran migrations. */
export function ensureUserVoiceColumns() {
  const sql = voiceDb();
  if (!sql) return Promise.resolve(false);
  if (!columnsReady) {
    columnsReady = (async () => {
      await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS voice_asr_base_url TEXT`;
      await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS voice_asr_model TEXT`;
      await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS voice_asr_api_key TEXT`;
      await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS voice_tts_base_url TEXT`;
      await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS voice_tts_model TEXT`;
      await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS voice_tts_api_key TEXT`;
      await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS voice_asr_profile TEXT`;
      await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS voice_tts_profile TEXT`;
      return true;
    })().catch((error) => {
      columnsReady = undefined;
      throw error;
    });
  }
  return columnsReady;
}

function usernameKey(username) {
  return String(username || '').trim().toLowerCase();
}

export async function loadUserVoiceRow(username) {
  const sql = voiceDb();
  if (!sql || !usernameKey(username)) return null;
  await ensureUserVoiceColumns();
  const rows = await sql`
    SELECT voice_asr_base_url, voice_asr_model, voice_asr_api_key,
           voice_tts_base_url, voice_tts_model, voice_tts_api_key
    FROM app_users WHERE username_key = ${usernameKey(username)} LIMIT 1
  `;
  return rows[0] ?? null;
}

export function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function modelIdOf(rawUrl) {
  try {
    return new URL(rawUrl).searchParams.get('model_id') || '';
  } catch {
    return '';
  }
}

/** Public view for the settings page. Never contains key material or the system upstream URL. */
export function publicUserVoice(row, env = process.env) {
  const slot = (kind) => {
    const baseUrl = clean(row?.[`voice_${kind}_base_url`]);
    const model = clean(row?.[`voice_${kind}_model`]);
    const keyConfigured = Boolean(clean(row?.[`voice_${kind}_api_key`]));
    const systemUrl = clean(kind === 'asr' ? env.VOICE_ASR_WS_URL : env.VOICE_TTS_WS_URL);
    const fallback = kind === 'asr' ? SYSTEM_VOICE_ASR_MODEL : SYSTEM_VOICE_TTS_MODEL;
    return {
      baseUrl,
      model,
      keyConfigured,
      custom: Boolean(baseUrl || model || keyConfigured),
      systemModel: modelIdOf(systemUrl) || fallback,
    };
  };
  return { asr: slot('asr'), tts: slot('tts') };
}

function isBlockedIp(address) {
  let ip = String(address || '').trim().toLowerCase();
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) ip = mapped[1];
  const version = isIP(ip);
  if (!version) return true;
  if (version === 4) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (ip === '::1' || ip === '::' || ip === '0:0:0:0:0:0:0:1') return true;
  if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
  if (ip.startsWith('fe80') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true;
  if (ip.startsWith('ff')) return true;
  return false;
}

/**
 * Validate a user-supplied speech WebSocket address. Same SSRF stance as the custom LLM guard,
 * but stricter: loopback is refused too, and query strings are allowed because the gateway
 * selects the model with `?type=...&model_id=...`.
 */
export function parseSafeVoiceWsUrl(raw) {
  const text = clean(raw);
  if (!text || text.length > 2048) throw new VoiceConfigError(400, '请填写有效的接口地址。');
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new VoiceConfigError(400, '接口地址格式不正确。');
  }
  if (url.protocol === 'https:') url.protocol = 'wss:';
  if (url.protocol !== 'wss:') {
    throw new VoiceConfigError(400, '语音接口地址需使用 wss://（或 https://）。');
  }
  if (url.username || url.password) {
    throw new VoiceConfigError(400, '接口地址不能包含账号密码。');
  }
  if (url.hash) throw new VoiceConfigError(400, '接口地址不能包含片段。');
  const path = url.pathname || '';
  if (path.includes('..')) throw new VoiceConfigError(400, '接口地址路径不合法。');
  let hostname = url.hostname.toLowerCase();
  if (hostname.startsWith('[') && hostname.endsWith(']')) hostname = hostname.slice(1, -1);
  if (!hostname) throw new VoiceConfigError(400, '接口地址格式不正确。');
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new VoiceConfigError(400, '不允许连接内网或本机地址。');
  }
  if (isIP(hostname) && isBlockedIp(hostname)) {
    throw new VoiceConfigError(400, '不允许连接内网、本机、链路本地或云元数据地址。');
  }
  return { href: url.toString(), hostname };
}

export async function assertSafeVoiceHost(hostname) {
  if (isIP(hostname)) {
    if (isBlockedIp(hostname)) throw new VoiceConfigError(400, '不允许连接内网、本机、链路本地或云元数据地址。');
    return;
  }
  let addresses;
  try {
    const result = await lookup(hostname, { all: true, verbatim: true });
    addresses = result.map((item) => item.address);
  } catch {
    throw new VoiceConfigError(400, '无法解析接口地址，请检查域名。');
  }
  if (!addresses.length || addresses.some((address) => isBlockedIp(address))) {
    throw new VoiceConfigError(400, '不允许连接内网、本机、链路本地或云元数据地址。');
  }
}

function validateModel(raw) {
  const model = clean(raw);
  if (model.length > 160 || /[\x00-\x1f\x7f]/.test(model)) {
    throw new VoiceConfigError(400, '请填写有效的模型名。');
  }
  return model;
}

/**
 * Save one or both slots. Per slot:
 * - reset: true clears base URL, model and key (back to system).
 * - baseUrl / model: the submitted text is stored; empty clears that field.
 * - apiKey: empty keeps the stored key.
 * A custom base URL requires the user's own key; the system key is never sent to a user-supplied host.
 */
export async function saveUserVoice(username, input) {
  const sql = voiceDb();
  if (!sql) throw new VoiceConfigError(503, '语音配置暂时无法保存。');
  await ensureUserVoiceColumns();
  const existing = await loadUserVoiceRow(username);
  if (!existing) {
    const found = await sql`SELECT 1 FROM app_users WHERE username_key = ${usernameKey(username)} LIMIT 1`;
    if (!found.length) throw new VoiceConfigError(404, '账号不存在');
  }
  const next = {};
  for (const kind of ['asr', 'tts']) {
    const label = kind === 'asr' ? '语音识别' : '语音朗读';
    const slot = input?.[kind] && typeof input[kind] === 'object' ? input[kind] : null;
    let baseUrl = clean(existing?.[`voice_${kind}_base_url`]);
    let model = clean(existing?.[`voice_${kind}_model`]);
    let apiKey = clean(existing?.[`voice_${kind}_api_key`]);
    if (slot) {
      if (slot.reset === true) {
        baseUrl = '';
        model = '';
        apiKey = '';
      } else {
        if (typeof slot.baseUrl === 'string') {
          const raw = slot.baseUrl.trim();
          if (raw) {
            const safe = parseSafeVoiceWsUrl(raw);
            await assertSafeVoiceHost(safe.hostname);
            baseUrl = safe.href;
          } else {
            baseUrl = '';
          }
        }
        if (typeof slot.model === 'string') model = validateModel(slot.model);
        if (typeof slot.apiKey === 'string' && slot.apiKey.trim()) {
          if (MASK_RE.test(slot.apiKey.trim())) {
            throw new VoiceConfigError(400, '遮罩不能作为新密钥，请留空以保留已有密钥。');
          }
          const key = slot.apiKey.trim();
          if (key.length > 4096 || /[\x00-\x1f\x7f]/.test(key)) {
            throw new VoiceConfigError(400, '请填写有效的密钥。');
          }
          apiKey = key;
        }
      }
    }
    if (baseUrl && !apiKey) {
      throw new VoiceConfigError(400, `${label}：自定义接口地址需要填写自己的密钥。`);
    }
    next[kind] = { baseUrl, model, apiKey };
  }
  const rows = await sql`
    UPDATE app_users SET
      voice_asr_base_url = ${next.asr.baseUrl || null},
      voice_asr_model = ${next.asr.model || null},
      voice_asr_api_key = ${next.asr.apiKey || null},
      voice_tts_base_url = ${next.tts.baseUrl || null},
      voice_tts_model = ${next.tts.model || null},
      voice_tts_api_key = ${next.tts.apiKey || null},
      updated_at = NOW()
    WHERE username_key = ${usernameKey(username)}
    RETURNING voice_asr_base_url, voice_asr_model, voice_asr_api_key,
              voice_tts_base_url, voice_tts_model, voice_tts_api_key
  `;
  if (!rows.length) throw new VoiceConfigError(404, '账号不存在');
  return publicUserVoice(rows[0]);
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

/**
 * Pure resolver. `user` is the saved slot for this kind ({ baseUrl, model, apiKey }).
 * System env is used for whatever the user left empty, except that a user-supplied
 * base URL never receives the system key.
 */
export function resolveVoiceUpstream(kind, user, env = process.env) {
  const systemUrl = clean(kind === 'asr' ? env.VOICE_ASR_WS_URL : env.VOICE_TTS_WS_URL);
  const systemKey = clean(env.VOICE_API_KEY) || clean(env.LLM_API_KEY);
  const userBase = clean(user?.baseUrl);
  const userKey = clean(user?.apiKey);
  const userModel = clean(user?.model);
  if (userBase && !userKey) {
    return { ok: false, custom: true, message: '自定义语音接口缺少密钥，请在「账号设置 → 语音」重新保存。' };
  }
  const base = userBase || systemUrl;
  const key = userBase ? userKey : (userKey || systemKey);
  if (!base) return { ok: false, custom: false, message: '语音服务未配置上游地址。' };
  if (!key) return { ok: false, custom: Boolean(userKey), message: 'VOICE_API_KEY / LLM_API_KEY 未配置' };
  return {
    ok: true,
    url: withModelId(base, userModel),
    key,
    customHost: Boolean(userBase),
    custom: Boolean(userBase || userKey || userModel),
  };
}

/**
 * System-default and legacy generic-form upstreams speak the gateway dialect,
 * unless the upstream host is official Doubao speech (openspeech.bytedance.com).
 * Official Doubao needs the volcengine binary protocol; its providers read
 * credentials from config (X-Api-Key when authMode is apiKey). A gateway
 * display model such as volc-asr-v2 is never copied into config.model, because
 * volcengine sends config.model as X-Api-Resource-Id; leaving it empty keeps the
 * volcengine defaults (ASR volc.seedasr.sauc.duration, TTS seed-tts-2.0).
 */
export function isOfficialDoubaoSpeechUrl(rawUrl) {
  try {
    return new URL(rawUrl).hostname.replace(/\.$/, '').toLowerCase() === 'openspeech.bytedance.com';
  } catch {
    return false;
  }
}

export function gatewayOrOfficialVolcTarget({ url, key, model, custom }) {
  if (isOfficialDoubaoSpeechUrl(url)) {
    return { ok: true, dialect: 'volcengine', url, key, custom, config: { authMode: 'apiKey', apiKey: key } };
  }
  const target = { ok: true, dialect: 'gateway', url, key, custom };
  if (model !== undefined) target.model = model;
  return target;
}

/**
 * Provider-aware resolution.
 * - User saved a speech profile (volcengine / tencent): use that provider's protocol and credentials.
 *   Endpoint: user's advanced override (SSRF-checked) or the official preset.
 * - Otherwise: system default AI Gateway from env (never SSRF-checked), legacy gateway dialect.
 */
export async function resolveSpeechTargetForCaller(kind, caller, env = process.env) {
  const username = clean(caller?.username);
  let profile = null;
  if (username) {
    try {
      const { loadSpeechProfileRows, profileFromRow } = await import('./speech-profiles.mjs');
      profile = profileFromRow(await loadSpeechProfileRows(username), kind);
    } catch {
      profile = null;
    }
  }
  if (profile?.provider) {
    const { officialEndpoint } = await import('./speech-profiles.mjs');
    const endpoint = clean(profile.endpoint) || officialEndpoint(profile.provider, kind);
    if (profile.endpoint) {
      try {
        const safe = parseSafeVoiceWsUrl(endpoint);
        await assertSafeVoiceHost(safe.hostname);
      } catch (error) {
        return { ok: false, custom: true, message: error instanceof Error ? `自定义语音接口地址不可用：${error.message}` : '自定义语音接口地址不可用。' };
      }
    }
    if (profile.legacyGateway) {
      // Saved with the earlier generic form (gateway dialect). Empty endpoint/key fall back to system env.
      const systemUrl = clean(kind === 'asr' ? env.VOICE_ASR_WS_URL : env.VOICE_TTS_WS_URL);
      const systemKey = clean(env.VOICE_API_KEY) || clean(env.LLM_API_KEY);
      const url = clean(profile.endpoint) || systemUrl;
      const key = profile.endpoint ? profile.apiKey : (profile.apiKey || systemKey);
      if (!url) return { ok: false, custom: false, message: '语音服务未配置上游地址。' };
      if (!key) return { ok: false, custom: true, message: '自定义语音接口缺少密钥，请在「账号设置 → 语音」重新保存。' };
      return gatewayOrOfficialVolcTarget({ url, key, model: profile.model, custom: true });
    }
    return { ok: true, dialect: profile.provider, url: endpoint, config: profile, custom: true };
  }
  const systemUrl = clean(kind === 'asr' ? env.VOICE_ASR_WS_URL : env.VOICE_TTS_WS_URL);
  const systemKey = clean(env.VOICE_API_KEY) || clean(env.LLM_API_KEY);
  if (!systemUrl) return { ok: false, custom: false, message: '语音服务未配置上游地址。' };
  if (!systemKey) return { ok: false, custom: false, message: 'VOICE_API_KEY / LLM_API_KEY 未配置' };
  return gatewayOrOfficialVolcTarget({ url: systemUrl, key: systemKey, custom: false });
}

/** Load the caller's saved speech settings and resolve the upstream for ASR or TTS. */
export async function resolveVoiceUpstreamForCaller(kind, caller, env = process.env) {
  let user = null;
  const username = clean(caller?.username);
  if (username) {
    try {
      const row = await loadUserVoiceRow(username);
      if (row) {
        user = {
          baseUrl: row[`voice_${kind}_base_url`],
          model: row[`voice_${kind}_model`],
          apiKey: row[`voice_${kind}_api_key`],
        };
      }
    } catch {
      user = null;
    }
  }
  const resolved = resolveVoiceUpstream(kind, user, env);
  if (resolved.ok && resolved.customHost) {
    try {
      const safe = parseSafeVoiceWsUrl(resolved.url);
      await assertSafeVoiceHost(safe.hostname);
    } catch (error) {
      return { ok: false, custom: true, message: error instanceof Error ? `自定义语音接口地址不可用：${error.message}` : '自定义语音接口地址不可用。' };
    }
  }
  return resolved;
}
