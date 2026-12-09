import { apiError, ApiError, readObject } from '@/lib/api';
import { appSessionUsername, isAdmin } from '@/lib/auth';
import {
  clearUserLlm,
  getUserLlmPublic,
  saveUserLlm,
  type UserLlmMode,
} from '@/lib/user-llm';

export const dynamic = 'force-dynamic';

function withAdminFlag<T extends { isAdmin: boolean; configured: boolean; mode: UserLlmMode }>(settings: T, admin: boolean): T {
  const mode: UserLlmMode = settings.configured ? 'custom' : (admin ? 'system' : 'custom');
  return { ...settings, isAdmin: admin, mode };
}

export async function GET(request: Request) {
  try {
    const username = appSessionUsername(request);
    if (!username) throw new ApiError(401, '请先登录');
    const admin = isAdmin(request);
    const settings = await getUserLlmPublic(username, { isAdmin: admin });
    // Never return the secret; only whether one is stored.
    return Response.json(withAdminFlag(settings, admin), { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiError(error);
  }
}

export async function PUT(request: Request) {
  try {
    const username = appSessionUsername(request);
    if (!username) throw new ApiError(401, '请先登录');
    const admin = isAdmin(request);
    const body = await readObject(request);
    const modeRaw = typeof body.mode === 'string' ? body.mode.trim() : '';
    const mode: UserLlmMode = modeRaw === 'system' ? 'system' : 'custom';

    if (mode === 'system') {
      if (!admin) throw new ApiError(403, '仅管理员可启用系统默认模型。');
      const cleared = await clearUserLlm(username, { isAdmin: true });
      const settings = withAdminFlag(cleared, true);
      if (!settings.systemConfigured) {
        throw new ApiError(400, '系统默认模型未配置或不可用，请联系运维检查服务端 LLM 环境变量。');
      }
      return Response.json(settings, { headers: { 'cache-control': 'no-store' } });
    }

    const settings = await saveUserLlm(username, {
      baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : '',
      model: typeof body.model === 'string' ? body.model : '',
      apiKey: typeof body.apiKey === 'string' ? body.apiKey : '',
      protocol: body.protocol,
    });
    return Response.json(withAdminFlag(settings, admin), { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiError(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const username = appSessionUsername(request);
    if (!username) throw new ApiError(401, '请先登录');
    const admin = isAdmin(request);
    const settings = await clearUserLlm(username, { isAdmin: admin });
    return Response.json(withAdminFlag(settings, admin), { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiError(error);
  }
}
