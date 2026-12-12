import { apiError, readObject, requiredText } from '@/lib/api';
import { authorizeProductAsk, AiLoginRequiredError, QuotaError } from '@/lib/app-account';
import { resolveAssistantTurn } from '@/lib/assistant-turn-server';
import { sanitizeModelId } from '@/lib/reader-prefs';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  try {
    const auth = await authorizeProductAsk(request);
    const body = await readObject(request);
    const question = requiredText(body.question, 'question', 2000);
    const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    if (Array.isArray(body.history)) for (const row of body.history.slice(-8)) {
      if (row && typeof row === 'object' && (row.role === 'user' || row.role === 'assistant') && typeof row.content === 'string') history.push({ role: row.role, content: row.content.slice(0, 1200) });
    }
    const result = await resolveAssistantTurn({
      question,
      history,
      surface: body.surface === 'report' ? 'report' : 'home',
      context: typeof body.context === 'string' ? body.context.slice(0, 200) : '',
      modelId: sanitizeModelId(body.modelId),
      providers: auth.providers,
    }, request.signal);
    // Both branches charge the user's credits for the tokens the intent call used.
    // A conversation answer is itself the reply, so it is authorized like a full ask
    // and fails with quota_exceeded when today's credits are gone.
    const quota = result.kind === 'conversation' ? await authorizeProductAsk(request) : auth;
    const headers = new Headers({ 'cache-control': 'no-store' });
    const cookie = quota.setCookie ?? auth.setCookie;
    if (cookie) headers.append('set-cookie', cookie);
    return Response.json({ ...result, quota: quota.state }, { headers });
  } catch (error) {
    if (error instanceof QuotaError || error instanceof AiLoginRequiredError) {
      const response = apiError(error);
      if (error.setCookie) response.headers.append('set-cookie', error.setCookie);
      return response;
    }
    return apiError(error);
  }
}
