'use client';

import { useEffect, useMemo, useState } from 'react';
import { PasswordInput } from '@/components/password-input';
import { refreshAccount } from '@/lib/account-client';
import {
  LLM_PROVIDER_PRESETS,
  findLlmProviderPreset,
  inferLlmProviderPresetId,
  type LlmApiProtocol,
  type LlmProviderPresetId,
} from '@/lib/llm-provider-presets';

type LlmMode = 'system' | 'custom';

type Draft = {
  baseUrl: string;
  model: string;
  apiKey: string;
  protocol: LlmApiProtocol;
};

type ListedModel = { id: string; name: string };


function trimSlash(value: string) {
  return value.trim().replace(/\/$/, '');
}

export function OwnLlmPanel() {
  const [ready, setReady] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [mode, setMode] = useState<LlmMode>('custom');
  const [configured, setConfigured] = useState(false);
  const [keyConfigured, setKeyConfigured] = useState(false);
  const [systemConfigured, setSystemConfigured] = useState(false);
  const [systemModel, setSystemModel] = useState<string | null>(null);
  const [presetId, setPresetId] = useState<LlmProviderPresetId>('custom');
  const [drafts, setDrafts] = useState<Partial<Record<LlmProviderPresetId, Draft>>>({});
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [protocol, setProtocol] = useState<LlmApiProtocol>('openai');
  const [busy, setBusy] = useState(false);
  const [listing, setListing] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [listed, setListed] = useState<ListedModel[]>([]);
  const [listHint, setListHint] = useState('');
  const [modelQuery, setModelQuery] = useState('');
  const [manualModel, setManualModel] = useState(false);

  const preset = findLlmProviderPreset(presetId) ?? LLM_PROVIDER_PRESETS[LLM_PROVIDER_PRESETS.length - 1];

  const filteredModels = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    if (!q) return listed;
    return listed.filter((item) => item.id.toLowerCase().includes(q) || item.name.toLowerCase().includes(q));
  }, [listed, modelQuery]);

  function applyPublic(body: {
    configured?: boolean;
    baseUrl?: string;
    model?: string;
    keyConfigured?: boolean;
    protocol?: string;
    mode?: string;
    isAdmin?: boolean;
    systemConfigured?: boolean;
    systemModel?: string | null;
  }) {
    const nextConfigured = Boolean(body.configured);
    const nextAdmin = Boolean(body.isAdmin);
    const nextProtocol = body.protocol === 'anthropic' ? 'anthropic' as const : 'openai' as const;
    const nextBase = body.baseUrl || '';
    const nextModel = body.model || '';
    const inferred = inferLlmProviderPresetId(nextBase, nextProtocol);
    setConfigured(nextConfigured);
    setKeyConfigured(Boolean(body.keyConfigured));
    setIsAdmin(nextAdmin);
    setSystemConfigured(Boolean(body.systemConfigured));
    setSystemModel(typeof body.systemModel === 'string' ? body.systemModel : null);
    setMode(body.mode === 'system' && nextAdmin ? 'system' : (nextConfigured || !nextAdmin ? 'custom' : 'system'));
    setPresetId(inferred);
    setBaseUrl(nextBase);
    setModel(nextModel);
    setApiKey('');
    setProtocol(nextProtocol);
    setDrafts((prev) => ({
      ...prev,
      [inferred]: {
        baseUrl: nextBase,
        model: nextModel,
        apiKey: '',
        protocol: nextProtocol,
      },
    }));
    setListed([]);
    setListHint('');
    setModelQuery('');
    setManualModel(true);
  }

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await fetch('/api/me/llm', { credentials: 'same-origin', cache: 'no-store' });
        const body = await response.json().catch(() => ({})) as Record<string, unknown>;
        if (!active) return;
        if (!response.ok) {
          setError(typeof body.error === 'string' ? body.error : '模型配置读取失败');
          setReady(true);
          return;
        }
        applyPublic(body as Parameters<typeof applyPublic>[0]);
        setReady(true);
      } catch {
        if (active) {
          setError('模型配置读取失败');
          setReady(true);
        }
      }
    })();
    return () => { active = false; };
  }, []);

  function snapshotCurrent(): Draft {
    return {
      baseUrl,
      model,
      apiKey,
      protocol,
    };
  }

  function switchPreset(nextId: LlmProviderPresetId) {
    if (nextId === presetId) return;
    const current = snapshotCurrent();
    const nextPreset = findLlmProviderPreset(nextId);
    if (!nextPreset) return;
    setDrafts((prev) => ({ ...prev, [presetId]: current }));
    const draft = drafts[nextId];
    if (draft) {
      setBaseUrl(draft.baseUrl);
      setModel(draft.model);
      setApiKey(draft.apiKey);
      setProtocol(draft.protocol);
    } else {
      setBaseUrl(nextPreset.defaultBaseUrl);
      setModel('');
      setApiKey('');
      setProtocol(nextPreset.protocol);
    }
    setPresetId(nextId);
    setListed([]);
    setListHint('');
    setModelQuery('');
    setManualModel(Boolean(draft?.model));
    setError('');
    setMessage('');
  }

  function switchProtocol(next: LlmApiProtocol) {
    setProtocol(next);
    setListed([]);
    setListHint('');
  }

  async function pullModels() {
    setListing(true);
    setError('');
    setListHint('');
    try {
      const response = await fetch('/api/me/llm/models', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          baseUrl: trimSlash(baseUrl),
          apiKey,
          protocol,
        }),
      });
      const body = await response.json().catch(() => ({})) as {
        ok?: boolean;
        models?: ListedModel[];
        message?: string;
        error?: string;
      };
      if (!response.ok) {
        setListed([]);
        setManualModel(true);
        setListHint(body.error || '拉取失败，请手动输入模型名。');
        return;
      }
      const models = Array.isArray(body.models) ? body.models : [];
      setListed(models);
      setListHint(body.message || (body.ok ? '' : '拉取未成功，可手动输入模型名。'));
      setManualModel(true);
      if (models.length && model && !models.some((item) => item.id === model)) {
        // keep typed model; user may still save it
      }
    } catch {
      setListed([]);
      setManualModel(true);
      setListHint('拉取失败，请手动输入模型名。');
    } finally {
      setListing(false);
    }
  }

  async function save() {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const payload = mode === 'system' && isAdmin
        ? { mode: 'system' as const }
        : {
            mode: 'custom' as const,
            baseUrl: trimSlash(baseUrl),
            model: model.trim(),
            apiKey,
            protocol,
          };
      const response = await fetch('/api/me/llm', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await response.json().catch(() => ({})) as Record<string, unknown> & { error?: string };
      if (!response.ok) {
        setError(body.error || '保存失败');
        return;
      }
      applyPublic(body as Parameters<typeof applyPublic>[0]);
      if (body.mode === 'system') {
        setMessage(body.systemModel ? `已切换为系统默认模型（${body.systemModel}）。` : '已切换为系统默认模型。');
      } else {
        setMessage('已保存。未配置自己的模型时仍可使用系统 AI（每天最多 10 次）。');
      }
      await refreshAccount();
    } catch {
      setError('保存失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  }

  const statusBadge = (() => {
    if (mode === 'system' && isAdmin) {
      if (!systemConfigured) return { tone: 'warn' as const, text: '未配置' };
      return { tone: 'ok' as const, text: systemModel ? `已连接 · ${systemModel}` : '已连接' };
    }
    if (!configured) return { tone: 'warn' as const, text: '未配置' };
    return { tone: 'ok' as const, text: model ? `已连接 · ${model}` : '已连接' };
  })();

  const canSaveCustom = Boolean(trimSlash(baseUrl) && model.trim() && (apiKey.trim() || keyConfigured));
  const saveDisabled = busy || !ready || (mode === 'custom' ? !canSaveCustom : false);

  return (
    <>
      <div className="prefs-model-head">
        <h3>LLM模型</h3>
        <span className={statusBadge.tone === 'ok' ? 'prefs-model-badge ok' : 'prefs-model-badge'}>{statusBadge.text}</span>
      </div>

      {!ready ? <p className="prefs-hint">正在读取模型配置…</p> : null}

      {ready && isAdmin ? (
        <>
          <p className="prefs-label">配置模式</p>
          <div className="prefs-segment" role="radiogroup" aria-label="配置模式">
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'system'}
              className={mode === 'system' ? 'on' : ''}
              onClick={() => { setMode('system'); setError(''); setMessage(''); }}
            >
              系统默认模型
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'custom'}
              className={mode === 'custom' ? 'on' : ''}
              onClick={() => { setMode('custom'); setError(''); setMessage(''); }}
            >
              自定义模型
            </button>
          </div>
        </>
      ) : null}

      {ready && mode === 'system' && isAdmin ? (
        <div className="prefs-model-summary">
          <p className="prefs-lead">使用服务端统一配置的系统默认模型。密钥由服务端管理，不会回显到此页。</p>
          {systemConfigured ? (
            <p className="prefs-hint">当前生效：{systemModel || '已配置'} · 服务可用</p>
          ) : (
            <p className="prefs-error">系统默认模型未配置或不可用。</p>
          )}
        </div>
      ) : null}

      {ready && mode === 'custom' ? (
        <>
          {!configured ? (
            <>
              <p className="prefs-lead">模型未配置</p>
              <p className="prefs-lead">填上接口地址、模型名和密钥。密钥只留在服务端。</p>
            </>
          ) : (
            <p className="prefs-lead">已配置自己的模型。密钥只留在服务端；再次打开时密钥框为空，留空保存表示保留已有密钥。</p>
          )}

          <p className="prefs-label">预设供应商</p>
          <div className="prefs-provider-grid" role="radiogroup" aria-label="预设供应商">
            {LLM_PROVIDER_PRESETS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={presetId === item.id}
                className={presetId === item.id ? 'on' : ''}
                onClick={() => switchPreset(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="prefs-url-label-row">
            <label className="prefs-field-label" htmlFor="prefs-llm-base">接口地址</label>
            {preset.allowProtocolSwitch ? (
              <div className="prefs-protocol-inline" role="radiogroup" aria-label="OpenAI兼容 / Anthropic兼容">
                <button type="button" role="radio" aria-checked={protocol === 'openai'} className={protocol === 'openai' ? 'on' : ''} onClick={() => switchProtocol('openai')}>OpenAI兼容</button>
                <button type="button" role="radio" aria-checked={protocol === 'anthropic'} className={protocol === 'anthropic' ? 'on' : ''} onClick={() => switchProtocol('anthropic')}>Anthropic兼容</button>
              </div>
            ) : null}
          </div>
          <input
            id="prefs-llm-base"
            className="prefs-field-input"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            onBlur={() => setBaseUrl((value) => trimSlash(value))}
            placeholder="https://网关主机/v1"
            autoComplete="off"
          />

          <label className="prefs-field-label" htmlFor="prefs-llm-key">密钥</label>
          <PasswordInput
            id="prefs-llm-key"
            className="prefs-field-input"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={keyConfigured ? '留空则保留已有密钥' : '必填'}
            autoComplete="off"
          />

          <div className="prefs-model-pick-head">
            <label className="prefs-field-label" htmlFor="prefs-llm-model">模型名</label>
            <button type="button" className="prefs-text" disabled={listing || busy || !trimSlash(baseUrl)} onClick={() => void pullModels()}>
              {listing ? '拉取中…' : '拉取模型'}
            </button>
          </div>

          {listed.length > 0 ? (
            <div className="prefs-model-list-wrap">
              <input
                className="prefs-field-input"
                value={modelQuery}
                onChange={(e) => setModelQuery(e.target.value)}
                placeholder="搜索已拉取的模型"
                aria-label="搜索模型"
                autoComplete="off"
              />
              <ul className="prefs-model-list" role="listbox" aria-label="模型列表">
                {filteredModels.length === 0 ? (
                  <li className="prefs-hint">没有匹配的模型，可在下方手动输入。</li>
                ) : filteredModels.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={model === item.id}
                      className={model === item.id ? 'on' : ''}
                      onClick={() => {
                        setModel(item.id);
                        setManualModel(false);
                      }}
                    >
                      {item.name}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {listHint ? <p className="prefs-hint">{listHint}</p> : null}

          <input
            id="prefs-llm-model"
            className="prefs-field-input"
            value={model}
            onChange={(e) => {
              setModel(e.target.value);
              setManualModel(true);
            }}
            placeholder="例如 gpt-4.1-mini"
            autoComplete="off"
          />
          {model ? (
            <p className="prefs-hint">
              已选中：{model}{manualModel && listed.length ? '（手动输入）' : ''}
            </p>
          ) : null}
        </>
      ) : null}

      {error ? <p className="prefs-error">{error}</p> : null}
      {message ? <p className="prefs-hint">{message}</p> : null}

      {ready ? (
        <div className="prefs-llm-actions">
          <button
            type="button"
            className="prefs-account-btn primary"
            disabled={saveDisabled}
            onClick={() => void save()}
          >
            {busy ? '保存中…' : '保存'}
          </button>
        </div>
      ) : null}
    </>
  );
}
