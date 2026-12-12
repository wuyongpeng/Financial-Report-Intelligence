import { apiError, ApiError, readObject } from '@/lib/api';
import { invalidateModelPrices, loadModelPrices, shanghaiDate } from '@/lib/app-account';
import { creditRateFor, parseCreditRates } from '@/lib/credit';
import { readGatewayModels } from '@/lib/ai-gateway';
import { requireAdmin } from '@/lib/auth';
import { ensureBackendSchema } from '@/lib/backend-schema';
import { getDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

type UsageRow = {
  model: string;
  calls: number | string;
  credits: number | string;
  prompt_tokens: number | string;
  completion_tokens: number | string;
};


export async function GET(request: Request) {
  const denied = requireAdmin(request);
  if (denied) return denied;
  try {
    await ensureBackendSchema();
    const [gateway, adminPrices, envPrices] = await Promise.all([
      readGatewayModels(),
      loadModelPrices(),
      Promise.resolve(parseCreditRates()),
    ]);
    const db = getDb();
    const today = shanghaiDate();
    const usage = await db<UsageRow[]>`
      SELECT model, COUNT(*)::int AS calls, COALESCE(SUM(credits), 0) AS credits,
        COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens, COALESCE(SUM(completion_tokens), 0) AS completion_tokens
      FROM ai_call_logs WHERE created_at >= ${new Date(`${today}T00:00:00+08:00`)}
      GROUP BY model
    `;
    const items = gateway.models.map((model) => {
      const rate = creditRateFor(model, { ...envPrices, ...adminPrices });
      const stats = usage.find((row) => row.model === model);
      return {
        model,
        inputPrice: rate.input,
        outputPrice: rate.output,
        priced: Boolean(adminPrices[model] ?? envPrices[model] ?? envPrices.default),
        calls: Number(stats?.calls ?? 0),
        credits: Number(stats?.credits ?? 0),
        promptTokens: Number(stats?.prompt_tokens ?? 0),
        completionTokens: Number(stats?.completion_tokens ?? 0),
      };
    });
    return Response.json(
      { reachable: gateway.reachable, authorized: gateway.authorized, items },
      { headers: { 'cache-control': 'no-store' } },
    );
  } catch (error) {
    return apiError(error);
  }
}

/** Save a model's price in yuan per 1,000 tokens. */
export async function PUT(request: Request) {
  const denied = requireAdmin(request);
  if (denied) return denied;
  try {
    const body = await readObject(request);
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    const price = (value: unknown, label: string) => {
      const number = Number(value);
      if (!Number.isFinite(number) || number < 0 || number > 1000) throw new ApiError(400, `${label}须为不小于 0 的数字`);
      return number;
    };
    if (!model || model.length > 160) throw new ApiError(400, '模型名无效');
    const inputPrice = price(body.inputPrice, '输入单价');
    const outputPrice = price(body.outputPrice, '输出单价');
    await ensureBackendSchema();
    await getDb()`
      INSERT INTO ai_model_prices (model, input_price, output_price, updated_at)
      VALUES (${model}, ${inputPrice}, ${outputPrice}, NOW())
      ON CONFLICT (model) DO UPDATE
        SET input_price = EXCLUDED.input_price, output_price = EXCLUDED.output_price, updated_at = NOW()
    `;
    invalidateModelPrices();
    return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return apiError(error);
  }
}
