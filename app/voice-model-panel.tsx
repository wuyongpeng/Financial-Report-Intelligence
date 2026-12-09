'use client';

import { useEffect, useState } from 'react';
import { PasswordInput } from '@/components/password-input';

type VoiceKind = 'asr' | 'tts';
type Provider = 'volcengine' | 'tencent';
type Choice = Provider | 'system';
type AuthMode = 'apiKey' | 'appToken';
type Preset = { id: string; label: string };

type SlotPublic = {
  provider: string;
  authMode: string;
  appId: string;
  endpoint: string;
  model: string;
  voice: string;
  apiKeyConfigured: boolean;
  accessTokenConfigured: boolean;
  secretIdConfigured: boolean;
  secretKeyConfigured: boolean;
  custom: boolean;
  systemModel: string;
};

type Draft = {
  provider: Choice;
  authMode: AuthMode;
  appId: string;
  apiKey: string;
  accessToken: string;
  secretId: string;
  secretKey: string;
  endpoint: string;
  model: string;
  voice: string;
  saved: SlotPublic | null;
};

type Presets = Record<VoiceKind, Record<Provider, { models: Preset[]; voices: Preset[] }>>;

const PROVIDERS: Array<{ id: Choice; label: string }> = [
  { id: 'system', label: '系统默认（豆包）' },
  { id: 'volcengine', label: 'volcengine（豆包语音）' },
  { id: 'tencent', label: 'tencent（腾讯云）' },
];

const KIND_TITLE: Record<VoiceKind, string> = { asr: '语音识别', tts: '语音朗读' };
const CUSTOM = '__custom__';

function emptyDraft(): Draft {
  return {
    provider: 'volcengine',
    authMode: 'apiKey',
    appId: '',
    apiKey: '',
    accessToken: '',
    secretId: '',
    secretKey: '',
    endpoint: '',
    model: '',
    voice: '',
    saved: null,
  };
}

function fromPublic(slot: Partial<SlotPublic> | undefined): Draft {
  const draft = emptyDraft();
  if (!slot) return draft;
  return {
    ...draft,
    provider: slot.provider === 'tencent' ? 'tencent' : slot.provider === 'volcengine' ? 'volcengine' : 'system',
    authMode: slot.authMode === 'appToken' ? 'appToken' : 'apiKey',
    appId: slot.appId || '',
    endpoint: slot.endpoint || '',
    model: slot.model || '',
    voice: slot.voice || '',
    saved: {
      provider: slot.provider || '',
      authMode: slot.authMode || 'apiKey',
      appId: slot.appId || '',
      endpoint: slot.endpoint || '',
      model: slot.model || '',
      voice: slot.voice || '',
      apiKeyConfigured: Boolean(slot.apiKeyConfigured),
      accessTokenConfigured: Boolean(slot.accessTokenConfigured),
      secretIdConfigured: Boolean(slot.secretIdConfigured),
      secretKeyConfigured: Boolean(slot.secretKeyConfigured),
      custom: Boolean(slot.custom),
      systemModel: slot.systemModel || '',
    },
  };
}

function slotPayload(draft: Draft) {
  if (draft.provider === 'system') return { reset: true };
  return {
    provider: draft.provider,
    authMode: draft.authMode,
    appId: draft.appId.trim(),
    apiKey: draft.apiKey,
    accessToken: draft.accessToken,
    secretId: draft.secretId,
    secretKey: draft.secretKey,
    endpoint: draft.endpoint.trim(),
    model: draft.model.trim(),
    voice: draft.voice.trim(),
  };
}

function PresetField({
  id,
  label,
  value,
  presets,
  placeholder,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  presets: Preset[];
  placeholder: string;
  onChange: (next: string) => void;
}) {
  const known = presets.some((item) => item.id === value);
  const [customMode, setCustomMode] = useState(Boolean(value) && !known);
  const showCustom = customMode || (Boolean(value) && !known);
  return (
    <>
      <label className="prefs-field-label" htmlFor={id}>{label}</label>
      <select
        id={id}
        className="prefs-field-input"
        value={showCustom ? CUSTOM : value}
        onChange={(event) => {
          if (event.target.value === CUSTOM) {
            setCustomMode(true);
            if (known) onChange('');
            return;
          }
          setCustomMode(false);
          onChange(event.target.value);
        }}
      >
        <option value="">默认</option>
        {presets.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        <option value={CUSTOM}>自定义…</option>
      </select>
      {showCustom ? (
        <input
          className="prefs-field-input prefs-voice-custom"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          aria-label={`${label}（自定义）`}
          autoComplete="off"
          spellCheck={false}
        />
      ) : null}
    </>
  );
}

export function VoiceModelPanel() {
  const [ready, setReady] = useState(false);
  const [drafts, setDrafts] = useState<Record<VoiceKind, Draft>>({ asr: emptyDraft(), tts: emptyDraft() });
  const [presets, setPresets] = useState<Presets | null>(null);
  const [official, setOfficial] = useState<Record<Provider, Record<VoiceKind, string>> | null>(null);
  const [advanced, setAdvanced] = useState<Record<VoiceKind, boolean>>({ asr: false, tts: false });
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState<VoiceKind | null>(null);
  const [status, setStatus] = useState<Record<VoiceKind, { tone: 'ok' | 'error'; text: string } | null>>({ asr: null, tts: null });
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  function applyPublic(body: { asr?: Partial<SlotPublic>; tts?: Partial<SlotPublic>; presets?: Presets; officialEndpoints?: Record<Provider, Record<VoiceKind, string>> }) {
    setDrafts({ asr: fromPublic(body.asr), tts: fromPublic(body.tts) });
    if (body.presets) setPresets(body.presets);
    if (body.officialEndpoints) setOfficial(body.officialEndpoints);
  }

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await fetch('/api/me/voice', { credentials: 'same-origin', cache: 'no-store' });
        const body = await response.json().catch(() => ({})) as Parameters<typeof applyPublic>[0] & { error?: string };
        if (!active) return;
        if (!response.ok) setError(body.error || '语音模型配置读取失败');
        else applyPublic(body);
      } catch {
        if (active) setError('语音模型配置读取失败');
      } finally {
        if (active) setReady(true);
      }
    })();
    return () => { active = false; };
  }, []);

  function patch(kind: VoiceKind, next: Partial<Draft>) {
    setDrafts((prev) => ({ ...prev, [kind]: { ...prev[kind], ...next } }));
  }

  async function put(payload: Record<string, unknown>, okText: string) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/me/voice', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await response.json().catch(() => ({})) as Parameters<typeof applyPublic>[0] & { error?: string };
      if (!response.ok) {
        setError(body.error || '保存失败');
        return;
      }
      applyPublic(body);
      setMessage(okText);
    } catch {
      setError('保存失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  }

  function save() {
    void put({
      asr: slotPayload(drafts.asr),
      tts: slotPayload(drafts.tts),
    }, '已保存。未配置的项继续使用系统豆包语音。');
  }

  function reset(kind: VoiceKind) {
    void put({ [kind]: { reset: true } }, `${KIND_TITLE[kind]}已恢复为系统豆包语音。`);
  }

  async function test(kind: VoiceKind) {
    setTesting(kind);
    setStatus((prev) => ({ ...prev, [kind]: null }));
    if (kind === 'tts') setPreview('');
    try {
      const response = await fetch('/api/me/voice/test', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind, config: slotPayload(drafts[kind]) }),
      });
      const body = await response.json().catch(() => ({})) as { ok?: boolean; message?: string; audioBase64?: string; mime?: string; error?: string };
      if (!response.ok) {
        setStatus((prev) => ({ ...prev, [kind]: { tone: 'error', text: body.error || '测试失败' } }));
        return;
      }
      setStatus((prev) => ({ ...prev, [kind]: { tone: body.ok ? 'ok' : 'error', text: body.message || (body.ok ? '连接成功' : '测试失败') } }));
      if (kind === 'tts' && body.ok && body.audioBase64) {
        setPreview(`data:${body.mime || 'audio/mpeg'};base64,${body.audioBase64}`);
      }
    } catch {
      setStatus((prev) => ({ ...prev, [kind]: { tone: 'error', text: '测试失败，请稍后重试' } }));
    } finally {
      setTesting(null);
    }
  }

  return (
    <div className="prefs-voice-models">
      <h4>语音模型</h4>
      <p className="prefs-lead">识别和朗读分开配置。不配置则使用系统的豆包语音。密钥只留在服务端，留空保存会保留已有密钥。</p>
      {!ready ? <p className="prefs-hint">正在读取语音模型配置…</p> : null}
      {ready ? (['asr', 'tts'] as VoiceKind[]).map((kind) => {
        const draft = drafts[kind];
        const saved = draft.saved;
        const isCustom = Boolean(saved?.custom);
        const providerPresets = (draft.provider === 'system' ? undefined : presets?.[kind]?.[draft.provider]) ?? { models: [], voices: [] };
        const officialUrl = draft.provider === 'system' ? '' : official?.[draft.provider]?.[kind] || '';
        const st = status[kind];
        return (
          <div className="prefs-voice-block" key={kind}>
            <div className="prefs-voice-block-head">
              <p className="prefs-label">{KIND_TITLE[kind]}</p>
              <span className={isCustom ? 'prefs-model-badge ok' : 'prefs-model-badge'}>
                {isCustom ? `自定义 · ${saved?.provider}` : `系统 · 豆包 ${saved?.systemModel || (kind === 'asr' ? 'volc-asr-v2' : 'seed-tts-2.0')}`}
              </span>
              {isCustom ? (
                <button type="button" className="prefs-text" disabled={busy} onClick={() => reset(kind)}>恢复系统默认</button>
              ) : null}
            </div>

            <p className="prefs-field-label">服务商</p>
            <div className="prefs-segment" role="radiogroup" aria-label={`${KIND_TITLE[kind]}服务商`}>
              {PROVIDERS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={draft.provider === item.id}
                  className={draft.provider === item.id ? 'on' : ''}
                  onClick={() => {
                    if (draft.provider === item.id) return;
                    patch(kind, { provider: item.id, model: '', voice: '', endpoint: '' });
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {draft.provider === 'system' ? (
              <p className="prefs-hint">使用服务端统一配置的系统豆包语音（{kind === 'asr' ? '识别' : '朗读'}：{saved?.systemModel || (kind === 'asr' ? 'volc-asr-v2' : 'seed-tts-2.0')}）。选择上面的服务商可改为自己的语音模型。</p>
            ) : null}

            {draft.provider === 'volcengine' ? (
              <>
                <p className="prefs-field-label">鉴权方式</p>
                <div className="prefs-segment" role="radiogroup" aria-label={`${KIND_TITLE[kind]}鉴权方式`}>
                  <button type="button" role="radio" aria-checked={draft.authMode === 'apiKey'} className={draft.authMode === 'apiKey' ? 'on' : ''} onClick={() => patch(kind, { authMode: 'apiKey' })}>API Key</button>
                  <button type="button" role="radio" aria-checked={draft.authMode === 'appToken'} className={draft.authMode === 'appToken' ? 'on' : ''} onClick={() => patch(kind, { authMode: 'appToken' })}>App ID + Access Token</button>
                </div>
                {draft.authMode === 'apiKey' ? (
                  <>
                    <label className="prefs-field-label" htmlFor={`prefs-voice-${kind}-apikey`}>API Key</label>
                    <PasswordInput
                      id={`prefs-voice-${kind}-apikey`}
                      className="prefs-field-input"
                      value={draft.apiKey}
                      onChange={(e) => patch(kind, { apiKey: e.target.value })}
                      placeholder={saved?.apiKeyConfigured && saved.provider === 'volcengine' ? '留空则保留已有密钥' : '豆包语音 API Key'}
                      autoComplete="off"
                    />
                  </>
                ) : (
                  <>
                    <label className="prefs-field-label" htmlFor={`prefs-voice-${kind}-appid`}>App ID</label>
                    <input id={`prefs-voice-${kind}-appid`} className="prefs-field-input" value={draft.appId} onChange={(e) => patch(kind, { appId: e.target.value })} autoComplete="off" spellCheck={false} />
                    <label className="prefs-field-label" htmlFor={`prefs-voice-${kind}-token`}>Access Token</label>
                    <PasswordInput
                      id={`prefs-voice-${kind}-token`}
                      className="prefs-field-input"
                      value={draft.accessToken}
                      onChange={(e) => patch(kind, { accessToken: e.target.value })}
                      placeholder={saved?.accessTokenConfigured ? '留空则保留已有密钥' : '豆包语音 Access Token'}
                      autoComplete="off"
                    />
                  </>
                )}
              </>
            ) : draft.provider === 'tencent' ? (
              <>
                <label className="prefs-field-label" htmlFor={`prefs-voice-${kind}-tc-appid`}>App ID</label>
                <input id={`prefs-voice-${kind}-tc-appid`} className="prefs-field-input" value={draft.appId} onChange={(e) => patch(kind, { appId: e.target.value })} autoComplete="off" spellCheck={false} />
                <label className="prefs-field-label" htmlFor={`prefs-voice-${kind}-sid`}>SecretId</label>
                <PasswordInput
                  id={`prefs-voice-${kind}-sid`}
                  className="prefs-field-input"
                  value={draft.secretId}
                  onChange={(e) => patch(kind, { secretId: e.target.value })}
                  placeholder={saved?.secretIdConfigured ? '留空则保留已有 SecretId' : '腾讯云 SecretId'}
                  autoComplete="off"
                />
                <label className="prefs-field-label" htmlFor={`prefs-voice-${kind}-skey`}>SecretKey</label>
                <PasswordInput
                  id={`prefs-voice-${kind}-skey`}
                  className="prefs-field-input"
                  value={draft.secretKey}
                  onChange={(e) => patch(kind, { secretKey: e.target.value })}
                  placeholder={saved?.secretKeyConfigured ? '留空则保留已有 SecretKey' : '腾讯云 SecretKey'}
                  autoComplete="off"
                />
              </>
            ) : null}

            {draft.provider !== 'system' && (providerPresets.models.length || kind === 'asr') ? (
              <PresetField
                id={`prefs-voice-${kind}-model`}
                label={draft.provider === 'volcengine' ? '模型（Resource ID）' : '模型（引擎）'}
                value={draft.model}
                presets={providerPresets.models}
                placeholder="输入模型 ID"
                onChange={(model) => patch(kind, { model })}
              />
            ) : null}
            {kind === 'tts' && draft.provider !== 'system' ? (
              <PresetField
                id={`prefs-voice-${kind}-voice`}
                label="音色"
                value={draft.voice}
                presets={providerPresets.voices}
                placeholder="输入音色 ID，复刻音色可直接填写"
                onChange={(voice) => patch(kind, { voice })}
              />
            ) : null}

            {draft.provider !== 'system' ? (
            <>
            <div className="prefs-voice-advanced">
              <button type="button" className="prefs-text" aria-expanded={advanced[kind]} onClick={() => setAdvanced((prev) => ({ ...prev, [kind]: !prev[kind] }))}>
                {advanced[kind] ? '收起高级设置' : '高级设置'}
              </button>
              {advanced[kind] ? (
                <>
                  <label className="prefs-field-label" htmlFor={`prefs-voice-${kind}-endpoint`}>接口地址（Endpoint）</label>
                  <input
                    id={`prefs-voice-${kind}-endpoint`}
                    className="prefs-field-input"
                    value={draft.endpoint}
                    onChange={(e) => patch(kind, { endpoint: e.target.value })}
                    placeholder={officialUrl || 'wss://'}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <p className="prefs-hint">留空使用官方地址{officialUrl ? `：${officialUrl}` : ''}。私有化或代理地址可在此覆盖。</p>
                </>
              ) : null}
            </div>

            <div className="prefs-voice-test">
              <button type="button" className="prefs-account-btn" disabled={testing !== null || busy} onClick={() => void test(kind)}>
                {testing === kind ? '测试中…' : kind === 'tts' ? '试听' : '测试连接'}
              </button>
              {st ? <span className={st.tone === 'ok' ? 'prefs-hint prefs-voice-ok' : 'prefs-error'}>{st.text}</span> : null}
            </div>
            </>
            ) : null}
            {kind === 'tts' && preview ? <audio className="prefs-voice-audio" controls src={preview} /> : null}
          </div>
        );
      }) : null}

      {error ? <p className="prefs-error prefs-voice-status">{error}</p> : null}
      {message ? <p className="prefs-hint">{message}</p> : null}

      {ready ? (
        <div className="prefs-llm-actions">
          <button type="button" className="prefs-account-btn primary" disabled={busy} onClick={save}>
            {busy ? '保存中…' : '保存'}
          </button>
        </div>
      ) : null}
    </div>
  );
}
