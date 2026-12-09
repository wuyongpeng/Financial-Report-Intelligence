import { apiError, ApiError, readObject } from '@/lib/api';
import { appSessionUsername } from '@/lib/auth';
import { listRemoteLlmModels } from '@/lib/llm-list-models';
import { normalizeLlmApiProtocol } from '@/lib/llm-provider-presets';
import { resolveUserLlmApiKey } from '@/lib/user-llm';

export const dynamic = 'force-dynamic';

/** Backend proxy for listing models. Login required. Uses SSRF-safe URL guard. */
export async function POST(request: Request) {
  try {
    const username = appSessionUsername(request);
    if (!username) throw new ApiError(401, '请先登录');
    const body = await readObject(request);
    const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl : '';
    const submittedKey = typeof body.apiKey === 'string' ? body.apiKey : '';
    const protocol = normalizeLlmApiProtocol(body.protocol);
    const apiKey = await resolveUserLlmApiKey(username, submittedKey);
    const result = await listRemoteLlmModels({ baseUrl, apiKey, protocol });
    return Response.json(result, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiError(error);
  }
}
