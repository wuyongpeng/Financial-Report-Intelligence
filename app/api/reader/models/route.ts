import { ApiError, apiError } from '@/lib/api';
import { appSessionUsername } from '@/lib/auth';
import { parseLlmProviders } from '@/lib/llm-providers';

export const dynamic = 'force-dynamic';

function isAutoLabel(value: string) {
  return /^(auto|automatic)$/i.test(value.trim());
}

/** Model names the reader may pin. No hosts, keys, or probe. Login required. */
export async function GET(request: Request) {
  try {
    const username = appSessionUsername(request);
    if (!username) throw new ApiError(401, '请先登录');
    const seen = new Set<string>();
    const models = [];
    for (const item of parseLlmProviders()) {
      if (seen.has(item.id)) continue;
      if (isAutoLabel(item.id) || isAutoLabel(item.model)) continue;
      seen.add(item.id);
      models.push({ id: item.id, model: item.model });
    }
    return Response.json(
      { models },
      { headers: { 'cache-control': 'no-store' } },
    );
  } catch (error) {
    return apiError(error);
  }
}
