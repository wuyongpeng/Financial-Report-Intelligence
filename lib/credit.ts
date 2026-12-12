import { parseModelUsage, type ModelUsage } from './model-usage';

/** Daily credits for a new account when USER_DAILY_CREDIT is not set. */
export const DEFAULT_DAILY_CREDIT = 20;

export type CreditRate = {
  /** Credits per 1,000 input tokens. */
  input: number;
  /** Credits per 1,000 output tokens. */
  output: number;
};

/** Used for models without an entry in LLM_CREDIT_RATES.
 *  A typical ask (10k input + 500 output tokens) costs about 1 credit. */
const FALLBACK_RATE: CreditRate = { input: 0.08, output: 0.4 };

export type CreditMeter = {
  /** Record the credits a finished model response consumed. Never throws. */
  charge: (usage: ModelUsage, model: string) => void;
};

function positiveNumber(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Daily credits granted to new accounts. 0 disables the grant. */
export function defaultDailyCredit(env: Record<string, string | undefined> = process.env) {
  const raw = Number(env.USER_DAILY_CREDIT);
  if (!Number.isInteger(raw) || raw < 0) return DEFAULT_DAILY_CREDIT;
  return raw;
}

/**
 * Parse LLM_CREDIT_RATES: {"default":{"input":0.08,"output":0.4},"model-name":{...}}.
 * Invalid entries are ignored.
 */
export function parseCreditRates(raw: string | undefined = process.env.LLM_CREDIT_RATES): Record<string, CreditRate> {
  const text = raw?.trim();
  if (!text) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    console.warn('[credit] LLM_CREDIT_RATES is not valid JSON, ignored');
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const rates: Record<string, CreditRate> = {};
  for (const [model, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const item = value as Record<string, unknown>;
    const input = positiveNumber(item.input);
    const output = positiveNumber(item.output);
    if (input == null || output == null) continue;
    rates[model.trim()] = { input, output };
  }
  return rates;
}

export function creditRateFor(model: string, rates: Record<string, CreditRate> = parseCreditRates()): CreditRate {
  return rates[model] ?? rates.default ?? FALLBACK_RATE;
}

/** Credits consumed by one model response, rounded to 4 decimals. */
export function creditCost(
  usage: ModelUsage,
  model: string,
  rates: Record<string, CreditRate> = parseCreditRates(),
) {
  const total = usage.totalTokens ?? 0;
  const promptTokens = usage.promptTokens ?? Math.max(total - (usage.completionTokens ?? 0), 0);
  const completionTokens = usage.completionTokens ?? Math.max(total - promptTokens, 0);
  const rate = creditRateFor(model, rates);
  const cost = (promptTokens * rate.input + completionTokens * rate.output) / 1000;
  return Math.round(cost * 10_000) / 10_000;
}

/** Read the usage object from a JSON response or from the last SSE event that carries one. */
export function extractModelUsage(text: string): ModelUsage | null {
  const whole = parseModelUsageJson(text);
  if (whole) return whole;
  const lines = text.split('\n');
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index].trim();
    if (!line.startsWith('data:')) continue;
    const usage = parseModelUsageJson(line.slice(5).trim());
    if (usage) return usage;
  }
  return null;
}

function parseModelUsageJson(text: string): ModelUsage | null {
  if (!text) return null;
  try {
    const payload = JSON.parse(text) as { usage?: unknown };
    return payload && typeof payload === 'object' ? parseModelUsage(payload.usage) : null;
  } catch {
    return null;
  }
}

/** One decimal at most: 12, 12.4, 0.1. */
export function formatCredit(value: number) {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}
