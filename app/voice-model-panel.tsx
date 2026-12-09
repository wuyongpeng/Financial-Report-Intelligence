'use client';

import { useEffect, useState } from 'react';
import { PasswordInput } from '@/components/password-input';

type VoiceKind = 'asr' | 'tts';

type SlotPublic = {
  baseUrl: string;
  model: string;
  keyConfigured: boolean;
  custom: boolean;
  systemModel: string;
};

type SlotDraft = {
  baseUrl: string;
  model: string;
  apiKey: string;
  keyConfigured: boolean;
  custom: boolean;
  systemModel: string;
};

const SLOT_COPY: Record<VoiceKind, { title: string; fallbackModel: string; basePlaceholder: string; modelPlaceholder: string }> = {
  asr: {
    title: '语音识别',
    fallbackModel: 'volc-asr-v2',
    basePlaceholder: 'wss://网关主机/v1/passthrough/aigc/websocket',
    modelPlaceholder: '留空使用系统默认',
  },
  tts: {
    title: '语音朗读',
    fallbackModel: 'seed-tts-2.0',
    basePlaceholder: 'wss://网关主机/v1/passthrough/aigc/websocket',
    modelPlaceholder: '留空使用系统默认',
  },
};

function emptyDraft(kind: VoiceKind): SlotDraft {
  return {
    baseUrl: '',
    model: '',
    apiKey: '',
    keyConfigured: false,
    custom: false,
    systemModel: SLOT_COPY[kind].fallbackModel,
  };
}

function toDraft(kind: VoiceKind, slot: Partial<SlotPublic> | undefined): SlotDraft {
  return {
    baseUrl: typeof slot?.baseUrl === 'string' ? slot.baseUrl : '',
    model: typeof slot?.model === 'string' ? slot.model : '',
    apiKey: '',
    keyConfigured: Boolean(slot?.keyConfigured),
    custom: Boolean(slot?.custom),
    systemModel: typeof slot?.systemModel === 'string' && slot.systemModel ? slot.systemModel : SLOT_COPY[kind].fallbackModel,
  };
}

export function VoiceModelPanel() {
  const [ready, setReady] = useState(false);
  const [asr, setAsr] = useState<SlotDraft>(() => emptyDraft('asr'));
  const [tts, setTts] = useState<SlotDraft>(() => emptyDraft('tts'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  function applyPublic(body: { asr?: Partial<SlotPublic>; tts?: Partial<SlotPublic> }) {
    setAsr(toDraft('asr', body.asr));
    setTts(toDraft('tts', body.tts));
  }

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await fetch('/api/me/voice', { credentials: 'same-origin', cache: 'no-store' });
        const body = await response.json().catch(() => ({})) as { asr?: Partial<SlotPublic>; tts?: Partial<SlotPublic>; error?: string };
        if (!active) return;
        if (!response.ok) {
          setError(body.error || '语音模型配置读取失败');
        } else {
          applyPublic(body);
        }
      } catch {
        if (active) setError('语音模型配置读取失败');
      } finally {
        if (active) setReady(true);
      }
    })();
    return () => { active = false; };
  }, []);

  async function submit(payload: Record<string, unknown>, okText: string) {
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
      const body = await response.json().catch(() => ({})) as { asr?: Partial<SlotPublic>; tts?: Partial<SlotPublic>; error?: string };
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
    void submit({
      asr: { baseUrl: asr.baseUrl.trim(), model: asr.model.trim(), apiKey: asr.apiKey },
      tts: { baseUrl: tts.baseUrl.trim(), model: tts.model.trim(), apiKey: tts.apiKey },
    }, '已保存。未填写的项继续使用系统豆包语音。');
  }

  function reset(kind: VoiceKind) {
    void submit({ [kind]: { reset: true } }, `${SLOT_COPY[kind].title}已恢复为系统豆包语音。`);
  }

  const setters: Record<VoiceKind, (next: SlotDraft) => void> = { asr: setAsr, tts: setTts };
  const drafts: Record<VoiceKind, SlotDraft> = { asr, tts };

  return (
    <div className="prefs-voice-models">
      <h4>语音模型</h4>
      <p className="prefs-lead">不填写则使用系统的豆包语音。密钥只留在服务端，留空保存会保留已有密钥。</p>
      {!ready ? <p className="prefs-hint">正在读取语音模型配置…</p> : null}
      {ready ? (['asr', 'tts'] as VoiceKind[]).map((kind) => {
        const draft = drafts[kind];
        const copy = SLOT_COPY[kind];
        const setDraft = setters[kind];
        return (
          <div className="prefs-voice-block" key={kind}>
            <div className="prefs-voice-block-head">
              <p className="prefs-label">{copy.title}</p>
              <span className={draft.custom ? 'prefs-model-badge ok' : 'prefs-model-badge'}>
                {draft.custom ? '自定义' : `系统 · 豆包 ${draft.systemModel}`}
              </span>
              {draft.custom ? (
                <button type="button" className="prefs-text" disabled={busy} onClick={() => reset(kind)}>恢复系统默认</button>
              ) : null}
            </div>

            <label className="prefs-field-label" htmlFor={`prefs-voice-${kind}-base`}>接口地址</label>
            <input
              id={`prefs-voice-${kind}-base`}
              className="prefs-field-input"
              value={draft.baseUrl}
              onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
              placeholder={copy.basePlaceholder}
              autoComplete="off"
              spellCheck={false}
            />

            <label className="prefs-field-label" htmlFor={`prefs-voice-${kind}-key`}>密钥</label>
            <PasswordInput
              id={`prefs-voice-${kind}-key`}
              className="prefs-field-input"
              value={draft.apiKey}
              onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
              placeholder={draft.keyConfigured ? '留空则保留已有密钥' : '使用自定义接口地址时必填'}
              autoComplete="off"
            />

            <label className="prefs-field-label" htmlFor={`prefs-voice-${kind}-model`}>模型名</label>
            <input
              id={`prefs-voice-${kind}-model`}
              className="prefs-field-input"
              value={draft.model}
              onChange={(e) => setDraft({ ...draft, model: e.target.value })}
              placeholder={`${copy.modelPlaceholder}（豆包 ${draft.systemModel}）`}
              autoComplete="off"
              spellCheck={false}
            />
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
