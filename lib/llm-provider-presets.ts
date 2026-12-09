export type LlmApiProtocol = 'openai' | 'anthropic';

export type LlmProviderPresetId =
  | 'openai'
  | 'anthropic'
  | 'deepseek'
  | 'openrouter'
  | 'siliconflow'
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
    id: 'openai',
    label: 'OpenAI',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.openai.com/v1',
    allowProtocolSwitch: false,
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    protocol: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com',
    allowProtocolSwitch: false,
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    allowProtocolSwitch: false,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    protocol: 'openai',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    allowProtocolSwitch: false,
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    protocol: 'openai',
    defaultBaseUrl: 'https://api.siliconflow.cn/v1',
    allowProtocolSwitch: false,
  },
  {
    id: 'custom',
    label: '自定义兼容',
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
  const normalized = baseUrl.trim().replace(/\/$/, '').toLowerCase();
  if (!normalized) return 'custom';
  for (const preset of LLM_PROVIDER_PRESETS) {
    if (preset.id === 'custom') continue;
    const def = preset.defaultBaseUrl.replace(/\/$/, '').toLowerCase();
    if (normalized === def || normalized.startsWith(def + '/')) return preset.id;
  }
  if (normalized.includes('api.anthropic.com')) return 'anthropic';
  if (normalized.includes('api.openai.com')) return 'openai';
  if (normalized.includes('api.deepseek.com')) return 'deepseek';
  if (normalized.includes('openrouter.ai')) return 'openrouter';
  if (normalized.includes('siliconflow')) return 'siliconflow';
  return 'custom';
}

export function normalizeLlmApiProtocol(value: unknown): LlmApiProtocol {
  return value === 'anthropic' ? 'anthropic' : 'openai';
}
