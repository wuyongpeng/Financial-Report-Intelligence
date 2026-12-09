import { apiError, ApiError, readObject } from '@/lib/api';
import { appSessionUsername } from '@/lib/auth';
import { VoiceConfigError } from '@/lib/voice/user-voice.mjs';
import { resolveTestProfile } from '@/lib/voice/speech-profiles.mjs';
import { testSpeechProfile } from '@/lib/voice/speech-test.mjs';

export const dynamic = 'force-dynamic';

/** Short upstream check with the form's temporary credentials. Never echoes secrets. */
export async function POST(request: Request) {
  try {
    const username = appSessionUsername(request);
    if (!username) throw new ApiError(401, '请先登录');
    const body = await readObject(request);
    const kind = body.kind === 'tts' ? 'tts' : 'asr';
    const slot = body.config && typeof body.config === 'object' ? (body.config as Record<string, unknown>) : {};
    const profile = await resolveTestProfile(username, kind, slot);
    const result = await testSpeechProfile(kind, profile);
    return Response.json(result, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    if (error instanceof VoiceConfigError) return apiError(new ApiError(error.status, error.message));
    return apiError(error);
  }
}
