import { ApiError } from '@/lib/api';
import { ensureBackendSchema } from '@/lib/backend-schema';
import { getDb } from '@/lib/db';
import type { LlmProvider } from '@/lib/llm-providers';
import { llmConfigured, llmModelName } from '@/lib/llm-providers';
import {
  normalizeLlmApiProtocol,
  type LlmApiProtocol,
} from '@/lib/llm-provider-presets';
import { assertSafeLlmHost, parseSafeLlmBaseUrl } from '@/lib/llm-url-guard';

export type UserLlmMode = 'system' | 'custom';

export type UserLlmPublic = {
  configured: boolean;
  baseUrl: string;
  model: string;
  keyConfigured: boolean;
  protocol: LlmApiProtocol;
  mode: UserLlmMode;
  isAdmin: boolean;
  systemConfigured: boolean;
  systemModel: string | null;
};

type UserLlmRow = {
  llm_base_url: string | null;
  llm_model: string | null;
  llm_api_key: string | null;
  llm_protocol: string | null;
};

const MASK_RE = /^[*•●·\s]+$/;

function usernameKey(username: string) {
  return username.trim().toLowerCase();
}

function isMaskOnly(value: string) {
  return Boolean(value) && MASK_RE.test(value);
}

function systemSummary() {
  return {
    systemConfigured: llmConfigured(),
    systemModel: llmModelName(),
  };
}

export function publicUserLlm(
  row: Partial<UserLlmRow> | null | undefined,
  options: { isAdmin?: boolean } = {},
): UserLlmPublic {
  const baseUrl = (row?.llm_base_url ?? '').trim();
  const model = (row?.llm_model ?? '').trim();
  const keyConfigured = Boolean((row?.llm_api_key ?? '').trim());
  const configured = Boolean(baseUrl && model && keyConfigured);
  const isAdmin = Boolean(options.isAdmin);
  const system = systemSummary();
  return {
    configured,
    baseUrl,
    model,
    keyConfigured,
    protocol: normalizeLlmApiProtocol(row?.llm_protocol),
    mode: configured ? 'custom' : (isAdmin ? 'system' : 'custom'),
    isAdmin,
    systemConfigured: system.systemConfigured,
    systemModel: system.systemModel,
  };
}

export async function loadUserLlmRow(username: string) {
  await ensureBackendSchema();
  const db = getDb();
  const rows = await db<UserLlmRow[]>`
    SELECT llm_base_url, llm_model, llm_api_key, llm_protocol
    FROM app_users
    WHERE username_key = ${usernameKey(username)}
    LIMIT 1
  `;
  return rows[0] ?? null;
}

export async function loadUserLlmProvider(username: string): Promise<LlmProvider | null> {
  const row = await loadUserLlmRow(username);
  const pub = publicUserLlm(row);
  if (!pub.configured || !row?.llm_api_key) return null;
  const safe = parseSafeLlmBaseUrl(pub.baseUrl);
  return {
    id: `user:${usernameKey(username)}`,
    baseUrl: safe.href,
    model: pub.model,
    apiKey: row.llm_api_key,
    protocol: pub.protocol,
  };
}

export async function getUserLlmPublic(username: string, options: { isAdmin?: boolean } = {}) {
  return publicUserLlm(await loadUserLlmRow(username), options);
}

export async function saveUserLlm(
  username: string,
  input: { baseUrl: string; model: string; apiKey: string; protocol?: unknown },
) {
  const model = input.model.trim();
  if (!model || model.length > 160 || /[\x00-\x1f]/.test(model)) {
    throw new ApiError(400, '请填写有效的模型名。');
  }
  const protocol = normalizeLlmApiProtocol(input.protocol);
  const safe = parseSafeLlmBaseUrl(input.baseUrl);
  const loopback = safe.hostname === 'localhost' || safe.hostname === '127.0.0.1' || safe.hostname === '::1';
  await assertSafeLlmHost(safe.hostname, loopback);

  let apiKey = typeof input.apiKey === 'string' ? input.apiKey : '';
  if (isMaskOnly(apiKey)) {
    throw new ApiError(400, '遮罩不能作为新密钥，请留空以保留已有密钥。');
  }
  await ensureBackendSchema();
  const db = getDb();
  const existing = await loadUserLlmRow(username);
  if (!apiKey.trim()) {
    apiKey = (existing?.llm_api_key ?? '').trim();
  } else {
    apiKey = apiKey.trim();
  }
  if (!apiKey || apiKey.length > 4096 || /[\x00-\x1f\x7f]/.test(apiKey)) {
    throw new ApiError(400, '请填写密钥；已有密钥时留空可保留。');
  }

  const rows = await db`
    UPDATE app_users
    SET llm_base_url=${safe.href}, llm_model=${model}, llm_api_key=${apiKey}, llm_protocol=${protocol}, updated_at=NOW()
    WHERE username_key=${usernameKey(username)}
    RETURNING id
  `;
  if (!rows.length) throw new ApiError(404, '账号不存在');
  return publicUserLlm(
    { llm_base_url: safe.href, llm_model: model, llm_api_key: apiKey, llm_protocol: protocol },
    { isAdmin: false },
  );
}

export async function clearUserLlm(username: string, options: { isAdmin?: boolean } = {}) {
  await ensureBackendSchema();
  const db = getDb();
  await db`
    UPDATE app_users
    SET llm_base_url=NULL, llm_model=NULL, llm_api_key=NULL, llm_protocol=NULL, updated_at=NOW()
    WHERE username_key=${usernameKey(username)}
  `;
  return publicUserLlm(null, options);
}

/** Resolve API key for list/proxy: use submitted key, else stored key. */
export async function resolveUserLlmApiKey(username: string, submitted: string) {
  const trimmed = typeof submitted === 'string' ? submitted.trim() : '';
  if (trimmed && !isMaskOnly(trimmed)) return trimmed;
  const row = await loadUserLlmRow(username);
  return (row?.llm_api_key ?? '').trim();
}
