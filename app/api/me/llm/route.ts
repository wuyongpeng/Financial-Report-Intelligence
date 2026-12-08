import { apiError, ApiError, readObject } from '@/lib/api';
import { appSessionUsername } from '@/lib/auth';
import { clearUserLlm, getUserLlmPublic, saveUserLlm } from '@/lib/user-llm';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const username = appSessionUsername(request);
    if (!username) throw new ApiError(401, '请先登录');
    const settings = await getUserLlmPublic(username);
    // Never return the secret; only whether one is stored.
    return Response.json(settings, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiError(error);
  }
}

export async function PUT(request: Request) {
  try {
    const username = appSessionUsername(request);
    if (!username) throw new ApiError(401, '请先登录');
    const body = await readObject(request);
    const settings = await saveUserLlm(username, {
      baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : '',
      model: typeof body.model === 'string' ? body.model : '',
      apiKey: typeof body.apiKey === 'string' ? body.apiKey : '',
    });
    return Response.json(settings, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiError(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const username = appSessionUsername(request);
    if (!username) throw new ApiError(401, '请先登录');
    const settings = await clearUserLlm(username);
    return Response.json(settings, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiError(error);
  }
}
