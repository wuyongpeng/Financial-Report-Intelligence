/**
 * Per-user speech profiles (ASR and TTS separately), stored as JSON in
 * app_users.voice_asr_profile / voice_tts_profile.
 *
 * Profile shape (server-side, includes secrets):
 * {
 *   provider: 'volcengine' | 'tencent',
 *   authMode: 'apiKey' | 'appToken',          // volcengine only
 *   apiKey, appId, accessToken,               // volcengine credentials
 *   secretId, secretKey,                      // tencent credentials (appId shared)
 *   endpoint,                                 // advanced override; empty = official preset
 *   model, voice
 * }
 * No profile => system default Doubao via VOICE_ASR_WS_URL / VOICE_TTS_WS_URL.
 */
import { VoiceConfigError, clean, ensureUserVoiceColumns, parseSafeVoiceWsUrl, assertSafeVoiceHost, voiceDb, SYSTEM_VOICE_ASR_MODEL, SYSTEM_VOICE_TTS_MODEL } from './user-voice.mjs';
import { OFFICIAL_ENDPOINTS, SPEECH_PRESETS } from './speech-providers.mjs';

const SECRET_FIELDS = ['apiKey', 'accessToken', 'secretId', 'secretKey'];
const MASK_RE = /^[*•●·\s]+$/;

function usernameKey(username) {
  return String(username || '').trim().toLowerCase();
}

export function emptyProfile() {
  return {
    provider: '',
    authMode: 'apiKey',
    apiKey: '',
    appId: '',
    accessToken: '',
    secretId: '',
    secretKey: '',
    endpoint: '',
    model: '',
    voice: '',
  };
}

function parseProfile(raw) {
  if (!raw) return null;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== 'object') return null;
    const base = emptyProfile();
    for (const key of Object.keys(base)) {
      if (typeof parsed[key] === 'string') base[key] = parsed[key].trim();
    }
    if (base.provider !== 'volcengine' && base.provider !== 'tencent') return null;
    if (base.authMode !== 'appToken') base.authMode = 'apiKey';
    return base;
  } catch {
    return null;
  }
}

/** Legacy columns from the first (generic base_url) version become a gateway-style volcengine profile. */
function legacyProfile(row, kind) {
  const baseUrl = clean(row?.[`voice_${kind}_base_url`]);
  const model = clean(row?.[`voice_${kind}_model`]);
  const apiKey = clean(row?.[`voice_${kind}_api_key`]);
  if (!baseUrl && !model && !apiKey) return null;
  return { ...emptyProfile(), provider: 'volcengine', legacyGateway: true, endpoint: baseUrl, model, apiKey };
}

export function profileFromRow(row, kind) {
  return parseProfile(row?.[`voice_${kind}_profile`]) ?? legacyProfile(row, kind);
}

export async function loadSpeechProfileRows(username) {
  const sql = voiceDb();
  if (!sql || !usernameKey(username)) return null;
  await ensureUserVoiceColumns();
  const rows = await sql`
    SELECT voice_asr_profile, voice_tts_profile,
           voice_asr_base_url, voice_asr_model, voice_asr_api_key,
           voice_tts_base_url, voice_tts_model, voice_tts_api_key
    FROM app_users WHERE username_key = ${usernameKey(username)} LIMIT 1
  `;
  return rows[0] ?? null;
}

function systemModel(kind, env) {
  const url = clean(kind === 'asr' ? env.VOICE_ASR_WS_URL : env.VOICE_TTS_WS_URL);
  try {
    const id = new URL(url).searchParams.get('model_id');
    if (id) return id;
  } catch { /* ignore */ }
  return kind === 'asr' ? SYSTEM_VOICE_ASR_MODEL : SYSTEM_VOICE_TTS_MODEL;
}

export function publicProfile(profile, kind, env = process.env) {
  const p = profile ?? emptyProfile();
  return {
    provider: p.provider || '',
    authMode: p.authMode === 'appToken' ? 'appToken' : 'apiKey',
    appId: p.appId || '',
    endpoint: p.endpoint || '',
    model: p.model || '',
    voice: p.voice || '',
    apiKeyConfigured: Boolean(p.apiKey),
    accessTokenConfigured: Boolean(p.accessToken),
    secretIdConfigured: Boolean(p.secretId),
    secretKeyConfigured: Boolean(p.secretKey),
    custom: Boolean(p.provider),
    systemModel: systemModel(kind, env),
  };
}

export async function getPublicSpeechProfiles(username) {
  const row = await loadSpeechProfileRows(username);
  return {
    asr: publicProfile(profileFromRow(row, 'asr'), 'asr'),
    tts: publicProfile(profileFromRow(row, 'tts'), 'tts'),
    presets: SPEECH_PRESETS,
    officialEndpoints: OFFICIAL_ENDPOINTS,
  };
}

function checkSecret(value, label) {
  const text = clean(value);
  if (text && MASK_RE.test(text)) throw new VoiceConfigError(400, `${label}：遮罩不能作为新密钥，请留空以保留已有密钥。`);
  if (text.length > 4096 || /[\x00-\x1f\x7f]/.test(text)) throw new VoiceConfigError(400, `${label}：密钥格式不正确。`);
  return text;
}

function checkPlain(value, label, max = 160) {
  const text = clean(value);
  if (text.length > max || /[\x00-\x1f\x7f]/.test(text)) throw new VoiceConfigError(400, `${label}格式不正确。`);
  return text;
}

/**
 * Merge a submitted slot into the stored profile.
 * - reset: true => back to system default.
 * - secret fields: blank keeps the stored secret.
 * - provider / authMode / appId / endpoint / model / voice: submitted value replaces stored.
 */
export async function mergeProfileInput(kind, stored, slot) {
  const label = kind === 'asr' ? '语音识别' : '语音朗读';
  if (!slot || typeof slot !== 'object') return stored;
  if (slot.reset === true) return null;
  const next = { ...(stored ?? emptyProfile()) };
  delete next.legacyGateway;
  if (typeof slot.provider === 'string') {
    const provider = slot.provider.trim();
    if (provider && provider !== 'volcengine' && provider !== 'tencent') {
      throw new VoiceConfigError(400, `${label}：不支持的服务商。`);
    }
    next.provider = provider;
  }
  if (!next.provider) return null;
  if (slot.authMode === 'appToken' || slot.authMode === 'apiKey') next.authMode = slot.authMode;
  if (typeof slot.appId === 'string') next.appId = checkPlain(slot.appId, `${label} App ID`, 64);
  if (typeof slot.model === 'string') next.model = checkPlain(slot.model, `${label}模型名`);
  if (typeof slot.voice === 'string') next.voice = checkPlain(slot.voice, `${label}音色`);
  for (const field of SECRET_FIELDS) {
    if (typeof slot[field] === 'string' && slot[field].trim()) {
      next[field] = checkSecret(slot[field], label);
    }
  }
  if (typeof slot.endpoint === 'string') {
    const raw = slot.endpoint.trim();
    if (raw) {
      const safe = parseSafeVoiceWsUrl(raw);
      await assertSafeVoiceHost(safe.hostname);
      next.endpoint = safe.href;
    } else {
      next.endpoint = '';
    }
  }
  if (next.provider === 'volcengine') {
    if (next.authMode === 'appToken') {
      if (!next.appId || !next.accessToken) throw new VoiceConfigError(400, `${label}：豆包 App ID + Access Token 鉴权需要同时填写两项。`);
    } else if (!next.apiKey) {
      throw new VoiceConfigError(400, `${label}：请填写豆包 API Key，或改用 App ID + Access Token。`);
    }
  } else if (!next.appId || !next.secretId || !next.secretKey) {
    throw new VoiceConfigError(400, `${label}：腾讯云需要填写 App ID、SecretId 和 SecretKey。`);
  }
  return next;
}

export async function saveSpeechProfiles(username, input) {
  const sql = voiceDb();
  if (!sql) throw new VoiceConfigError(503, '语音配置暂时无法保存。');
  await ensureUserVoiceColumns();
  const row = await loadSpeechProfileRows(username);
  const exists = row ?? (await sql`SELECT 1 FROM app_users WHERE username_key = ${usernameKey(username)} LIMIT 1`)[0];
  if (!exists) throw new VoiceConfigError(404, '账号不存在');
  const asr = await mergeProfileInput('asr', profileFromRow(row, 'asr'), input?.asr);
  const tts = await mergeProfileInput('tts', profileFromRow(row, 'tts'), input?.tts);
  await sql`
    UPDATE app_users SET
      voice_asr_profile = ${asr ? JSON.stringify(asr) : null},
      voice_tts_profile = ${tts ? JSON.stringify(tts) : null},
      voice_asr_base_url = NULL, voice_asr_model = NULL, voice_asr_api_key = NULL,
      voice_tts_base_url = NULL, voice_tts_model = NULL, voice_tts_api_key = NULL,
      updated_at = NOW()
    WHERE username_key = ${usernameKey(username)}
  `;
  return {
    asr: publicProfile(asr, 'asr'),
    tts: publicProfile(tts, 'tts'),
    presets: SPEECH_PRESETS,
    officialEndpoints: OFFICIAL_ENDPOINTS,
  };
}

/**
 * For "测试连接 / 试听": build the profile to test from the current form,
 * falling back to stored secrets when the form leaves a secret blank.
 */
export async function resolveTestProfile(username, kind, slot) {
  const row = await loadSpeechProfileRows(username);
  const stored = profileFromRow(row, kind);
  const merged = await mergeProfileInput(kind, stored, { ...(slot || {}), reset: false });
  if (!merged) throw new VoiceConfigError(400, '请先选择服务商并填写凭证。');
  return merged;
}

export function officialEndpoint(provider, kind) {
  return OFFICIAL_ENDPOINTS[provider]?.[kind] || '';
}
