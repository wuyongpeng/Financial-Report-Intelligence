import { ApiError } from '@/lib/api';
import type { LlmApiProtocol } from '@/lib/llm-provider-presets';
import { assertSafeLlmHost, parseSafeLlmBaseUrl } from '@/lib/llm-url-guard';

export type ListedLlmModel = { id: string; name: string };

export type ListLlmModelsResult = {
  ok: boolean;
  models: ListedLlmModel[];
  message: string;
};

const ANTHROPIC_FALLBACK: ListedLlmModel[] = [
  { id: 'claude-sonnet-4-5', name: 'claude-sonnet-4-5' },
  { id: 'claude-opus-4-5', name: 'claude-opus-4-5' },
  { id: 'claude-haiku-4-5', name: 'claude-haiku-4-5' },
  { id: 'claude-3-5-sonnet-latest', name: 'claude-3-5-sonnet-latest' },
];

function asModelList(raw: unknown): ListedLlmModel[] {
  const rows = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { data?: unknown }).data)
      ? (raw as { data: unknown[] }).data
      : raw && typeof raw === 'object' && Array.isArray((raw as { models?: unknown }).models)
        ? (raw as { models: unknown[] }).models
        : [];
  const out: ListedLlmModel[] = [];
  const seen = new Set<string>();
  for (const item of rows) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const id = String(row.id ?? row.model ?? row.name ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = String(row.name ?? row.id ?? id).trim() || id;
    out.push({ id, name });
  }
  return out;
}

async function safeBase(raw: string) {
  const safe = parseSafeLlmBaseUrl(raw);
  const loopback = safe.hostname === 'localhost' || safe.hostname === '127.0.0.1' || safe.hostname === '::1';
  await assertSafeLlmHost(safe.hostname, loopback);
  return safe;
}

function modelsUrl(baseHref: string, protocol: LlmApiProtocol) {
  const root = baseHref.replace(/\/$/, '');
  if (protocol === 'anthropic') {
    if (root.endsWith('/v1')) return `${root}/models`;
    return `${root}/v1/models`;
  }
  return `${root}/models`;
}

/**
 * Proxy-friendly model listing. Never throws for upstream failures — returns ok:false
 * so the UI can fall back to manual model entry without blocking save.
 */
export async function listRemoteLlmModels(input: {
  baseUrl: string;
  apiKey: string;
  protocol: LlmApiProtocol;
  signal?: AbortSignal;
}): Promise<ListLlmModelsResult> {
  let safe;
  try {
    safe = await safeBase(input.baseUrl);
  } catch (error) {
    const message = error instanceof ApiError ? error.message : '接口地址无效';
    return { ok: false, models: [], message };
  }
  const apiKey = input.apiKey.trim();
  if (!apiKey) {
    return { ok: false, models: [], message: '请先填写密钥，或保存后再拉取（将使用已存密钥）。' };
  }

  const url = modelsUrl(safe.href, input.protocol);
  const headers: Record<string, string> = { accept: 'application/json' };
  if (input.protocol === 'anthropic') {
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else {
    headers.authorization = `Bearer ${apiKey}`;
  }

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers,
      signal: input.signal ?? AbortSignal.timeout(20_000),
      redirect: 'error',
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      const brief = text.slice(0, 180).trim();
      if (input.protocol === 'anthropic') {
        return {
          ok: true,
          models: ANTHROPIC_FALLBACK,
          message: `上游未返回模型列表（HTTP ${response.status}），已提供常用 Anthropic 模型供选择；也可手动输入。`,
        };
      }
      return {
        ok: false,
        models: [],
        message: brief
          ? `拉取失败（HTTP ${response.status}）：${brief}`
          : `拉取失败（HTTP ${response.status}）。可手动输入模型名后保存。`,
      };
    }
    const payload = await response.json().catch(() => null);
    const models = asModelList(payload);
    if (!models.length) {
      if (input.protocol === 'anthropic') {
        return {
          ok: true,
          models: ANTHROPIC_FALLBACK,
          message: '上游未提供可用列表，已提供常用 Anthropic 模型；也可手动输入。',
        };
      }
      return { ok: false, models: [], message: '上游未返回可用模型，请手动输入模型名。' };
    }
    return { ok: true, models, message: '' };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return { ok: false, models: [], message: '拉取超时，请手动输入模型名。' };
    }
    if (input.protocol === 'anthropic') {
      return {
        ok: true,
        models: ANTHROPIC_FALLBACK,
        message: '无法连接上游模型列表，已提供常用 Anthropic 模型；也可手动输入。',
      };
    }
    return { ok: false, models: [], message: '无法连接上游，请手动输入模型名后保存。' };
  }
}
