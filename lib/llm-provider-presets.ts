export type LlmApiProtocol = 'openai' | 'anthropic';

export type LlmProviderPresetId =
  | 'deepseek'
  | 'glm'
  | 'doubao'
  | 'kimi'
  | 'qwen'
  | 'custom';

export type LlmProviderPreset = {
  id: LlmProviderPresetId;
  label: string;
  protocol: LlmApiProtocol;
  /** Empty for custom — user must fill. */
  defaultBaseUrl: string;
  /** When true, UI shows an explicit OpenAI / Anthropic protocol switch. */
  allowProtocolSwitch: boolean;
};

export const LLM_PROVIDER_PRESETS: LlmProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    allowProtocolSwitch: false,
  },
  {
    id: 'glm',
    label: 'GLM',
    protocol: 'openai',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    allowProtocolSwitch: false,
  },
  {
    id: 'doubao',
    label: 'Doubao',
    protocol: 'openai',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    allowProtocolSwitch: false,
  },
  {
    id: 'kimi',
    label: 'Kimi',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    allowProtocolSwitch: false,
  },
  {
    id: 'qwen',
    label: 'Qwen',
    protocol: 'openai',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    allowProtocolSwitch: false,
  },
  {
    id: 'custom',
    label: 'Custom',
    protocol: 'openai',
    defaultBaseUrl: '',
    allowProtocolSwitch: true,
  },
];

export function findLlmProviderPreset(id: string | null | undefined) {
  return LLM_PROVIDER_PRESETS.find((item) => item.id === id) ?? null;
}

/** Best-effort match of a stored base URL back to a preset (for draft restore). */
export function inferLlmProviderPresetId(baseUrl: string, _protocol: LlmApiProtocol = 'openai'): LlmProviderPresetId {
  const normalized = baseUrl.trim().replace(/\/+$/, '').toLowerCase();
  if (!normalized) return 'custom';
  for (const preset of LLM_PROVIDER_PRESETS) {
    if (preset.id === 'custom') continue;
    const def = preset.defaultBaseUrl.replace(/\/+$/, '').toLowerCase();
    if (normalized === def || normalized.startsWith(def + '/')) return preset.id;
  }
  let host = '';
  try {
    host = new URL(normalized.includes('://') ? normalized : 'https://' + normalized).hostname;
  } catch {
    host = '';
  }
  const hostIs = (domain: string) => host === domain || host.endsWith('.' + domain);
  if (hostIs('deepseek.com')) return 'deepseek';
  if (hostIs('bigmodel.cn')) return 'glm';
  if (hostIs('volces.com')) return 'doubao';
  if (hostIs('moonshot.cn') || hostIs('moonshot.ai')) return 'kimi';
  if (hostIs('dashscope.aliyuncs.com') || hostIs('dashscope-intl.aliyuncs.com')) return 'qwen';
  // Legacy presets (openai / anthropic / openrouter / siliconflow) and anything unknown fall back to custom.
  return 'custom';
}

export function normalizeLlmApiProtocol(value: unknown): LlmApiProtocol {
  return value === 'anthropic' ? 'anthropic' : 'openai';
}
