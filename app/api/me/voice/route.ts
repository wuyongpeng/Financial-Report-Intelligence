import { apiError, ApiError, readObject } from '@/lib/api';
import { appSessionUsername } from '@/lib/auth';
import {
  loadUserVoiceRow,
  publicUserVoice,
  saveUserVoice,
  VoiceConfigError,
} from '@/lib/voice/user-voice.mjs';

export const dynamic = 'force-dynamic';

function toApiError(error: unknown) {
  if (error instanceof VoiceConfigError) return new ApiError(error.status, error.message);
  return error;
}

/** Registered users (including a registered admin account) manage their own speech models. Guests: 401. */
export async function GET(request: Request) {
  try {
    const username = appSessionUsername(request);
    if (!username) throw new ApiError(401, '请先登录');
    const row = await loadUserVoiceRow(username);
    return Response.json(publicUserVoice(row), { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiError(toApiError(error));
  }
}

export async function PUT(request: Request) {
  try {
    const username = appSessionUsername(request);
    if (!username) throw new ApiError(401, '请先登录');
    const body = await readObject(request);
    const settings = await saveUserVoice(username, { asr: body.asr, tts: body.tts });
    return Response.json(settings, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiError(toApiError(error));
  }
}
