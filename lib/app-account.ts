import { promisify } from 'node:util';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { ApiError } from '@/lib/api';
import { ensureBackendSchema } from '@/lib/backend-schema';
import { getDb } from '@/lib/db';
import {
  appSessionUsername,
  appUserRole,
  ensureGuestSession,
  isAdmin,
  validAppCredentials,
} from '@/lib/auth';
import { DEFAULT_DAILY_CREDIT, creditCost, defaultDailyCredit, type CreditMeter, type CreditRate } from '@/lib/credit';
import { githubOAuthConfigured } from '@/lib/github-oauth';
import { parseLlmProviders, type LlmProvider } from '@/lib/llm-providers';
import { getUserLlmPublic, loadUserLlmProvider } from '@/lib/user-llm';

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, keylen: number, options: { N: number; r: number; p: number }) => Promise<Buffer>;

export const SUGGEST_REGISTER_AFTER = 3;
export const REGISTRATION_CLOSED_MESSAGE = '当前未开放注册，请联系管理员。';

/** Set APP_REGISTRATION_OPEN=false to stop new accounts from being created. */
export function registrationOpen(env: Record<string, string | undefined> = process.env) {
  return env.APP_REGISTRATION_OPEN !== 'false';
}

/** Credits the daily check-in adds to today's grant. */
export function checkinBonusCredits(env: Record<string, string | undefined> = process.env) {
  const raw = Number(env.CHECKIN_BONUS_CREDITS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 100;
}
/** Credits a new account receives each day (Asia/Shanghai day). */
export const DEFAULT_USER_DAILY_CREDIT = DEFAULT_DAILY_CREDIT;

const USERNAME_RE = /^[A-Za-z0-9_\u4e00-\u9fff]{2,32}$/;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 32;

export type AccountRole = 'guest' | 'user';

export type QuotaState = {
  role: AccountRole;
  username: string | null;
  /** Credits spent today. Resets with the Asia/Shanghai day. */
  creditSpent: number;
  /** Credits granted for today. Null when unlimited. */
  dailyCredit: number | null;
  creditRemaining: number | null;
  unlimited: boolean;
  suggestRegister: boolean;
  aiAllowed: boolean;
  customLlmConfigured: boolean;
  adminSession: boolean;
};

export class QuotaError extends ApiError {
  constructor(message: string, public quota: QuotaState, public setCookie?: string) {
    super(429, message, { code: 'quota_exceeded', quota });
  }
}

export const AI_LOGIN_REQUIRED_MESSAGE = '注册或登录后才能使用 AI。';

export class AiLoginRequiredError extends ApiError {
  constructor(message = AI_LOGIN_REQUIRED_MESSAGE, public quota?: QuotaState, public setCookie?: string) {
    super(401, message, { code: 'ai_login_required', ...(quota ? { quota } : {}) });
  }
}

export const CREDIT_EXHAUSTED_MESSAGE = '今天的积分已用完，明天会自动恢复。也可以改用自己的模型，或联系管理员调整积分。';

export const ACCOUNT_DISABLED_MESSAGE = '该账号已停用，如需恢复请联系管理员。';

export class AccountDisabledError extends ApiError {
  constructor() {
    super(403, ACCOUNT_DISABLED_MESSAGE, { code: 'account_disabled' });
  }
}

export function usernameKey(username: string) {
  return username.trim().toLowerCase();
}

export function parseUnlimitedTokenUsers(raw: string | undefined = process.env.UNLIMITED_TOKEN_USERS) {
  if (!raw) return new Set<string>();
  return new Set(raw.split(',').map((item) => usernameKey(item)).filter(Boolean));
}

export function isUnlimitedUsername(username: string, raw?: string) {
  return parseUnlimitedTokenUsers(raw).has(usernameKey(username));
}

export function shanghaiDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function shouldSuggestRegister(role: AccountRole, askCount: number) {
  return role === 'guest' && askCount > SUGGEST_REGISTER_AFTER;
}

export function validateUsername(username: string) {
  const value = username.trim();
  if (!USERNAME_RE.test(value)) return '请使用 2–32 位字母、数字、下划线或中文作为用户名';
  return null;
}

export function validatePassword(password: string) {
  if (typeof password !== 'string' || password.length < 6 || password.length > 72) {
    return '密码长度需要 6–72 位';
  }
  return null;
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT_KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string) {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = Buffer.from(parts[4], 'hex');
  const expected = Buffer.from(parts[5], 'hex');
  if (!N || !r || !p || salt.length === 0 || expected.length === 0) return false;
  const actual = await scryptAsync(password, salt, expected.length, { N, r, p });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function quotaMessage(role: AccountRole) {
  if (role === 'guest') return AI_LOGIN_REQUIRED_MESSAGE;
  return CREDIT_EXHAUSTED_MESSAGE;
}

function buildState(input: {
  role: AccountRole;
  username: string | null;
  creditSpent: number;
  dailyCredit: number | null;
  unlimited: boolean;
  aiAllowed?: boolean;
  customLlmConfigured?: boolean;
  adminSession?: boolean;
}): QuotaState {
  // Unlimited accounts report no remaining figure; the day's spend is still tracked.
  const remaining = input.dailyCredit == null
    ? null
    : Math.round(Math.max(0, input.dailyCredit - input.creditSpent) * 10_000) / 10_000;
  return {
    role: input.role,
    username: input.username,
    creditSpent: input.creditSpent,
    dailyCredit: input.dailyCredit,
    creditRemaining: remaining,
    unlimited: input.unlimited,
    suggestRegister: shouldSuggestRegister(input.role, 0),
    aiAllowed: input.aiAllowed ?? (input.role === 'user' || Boolean(input.adminSession)),
    customLlmConfigured: Boolean(input.customLlmConfigured),
    adminSession: Boolean(input.adminSession),
  };
}

function creditSubjectKey(username: string, day: string) {
  return `user-credit:${usernameKey(username)}:${day}`;
}

type UserAccountRow = {
  daily_credit: number | null;
  unlimited: boolean;
  disabled_at: string | Date | null;
};

function isDisabledAccount(disabledAt: string | Date | null | undefined) {
  return disabledAt != null && disabledAt !== '';
}

export function generateTemporaryPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = randomBytes(12);
  let out = '';
  for (const byte of bytes) out += alphabet[byte % alphabet.length];
  return out;
}

async function loadUserAccount(username: string) {
  const db = getDb();
  const rows = await db<UserAccountRow[]>`
    SELECT daily_credit, unlimited, disabled_at FROM app_users WHERE username_key = ${usernameKey(username)} LIMIT 1
  `;
  return rows[0] ?? null;
}

async function loadUserQuota(username: string) {
  const account = await loadUserAccount(username);
  if (account && isDisabledAccount(account.disabled_at)) throw new AccountDisabledError();
  const unlimited = isUnlimitedUsername(username) || Boolean(account?.unlimited);
  const granted = Number(account?.daily_credit ?? defaultDailyCredit());
  if (unlimited || !Number.isFinite(granted)) return { dailyCredit: null };
  const bonus = await readCreditBonus(creditBonusKey(username, shanghaiDate()));
  return { dailyCredit: Math.max(0, granted) + bonus };
}

async function readCreditSpent(key: string) {
  const db = getDb();
  const rows = await db<{ spent: number }[]>`SELECT spent FROM credit_counters WHERE subject_key = ${key} LIMIT 1`;
  return Number(rows[0]?.spent ?? 0);
}

let priceCache: { at: number; rates: Record<string, CreditRate> } | null = null;
const PRICE_CACHE_MS = 30_000;

/** Model prices in yuan per 1,000 tokens. The admin page 模型管理 wins, then LLM_CREDIT_RATES. */
export async function loadModelPrices() {
  if (priceCache && Date.now() - priceCache.at < PRICE_CACHE_MS) return priceCache.rates;
  const db = getDb();
  const rows = await db<Array<{ model: string; input_price: number | string; output_price: number | string }>>`
    SELECT model, input_price, output_price FROM ai_model_prices
  `;
  const rates: Record<string, CreditRate> = {};
  for (const row of rows) rates[row.model] = { input: Number(row.input_price), output: Number(row.output_price) };
  priceCache = { at: Date.now(), rates };
  return rates;
}

export function invalidateModelPrices() {
  priceCache = null;
}

/** Add what one model response consumed to the user's spend for the day, and log the call. */
async function chargeCredit(key: string, username: string, model: string, usage: Parameters<typeof creditCost>[0]) {
  const cost = creditCost(usage, model, await loadModelPrices());
  const db = getDb();
  if (cost > 0) {
    await db`
      INSERT INTO credit_counters (subject_key, spent, updated_at)
      VALUES (${key}, ${cost}, NOW())
      ON CONFLICT (subject_key) DO UPDATE
        SET spent = credit_counters.spent + ${cost}, updated_at = NOW()
    `;
  }
  await db`
    INSERT INTO ai_call_logs (username_key, model, prompt_tokens, completion_tokens, credits)
    VALUES (${usernameKey(username)}, ${model}, ${usage.promptTokens ?? 0}, ${usage.completionTokens ?? 0}, ${cost})
  `;
}

/** Extra credits granted for one day, for example by the daily check-in. */
async function readCreditBonus(key: string) {
  const rows = await getDb()<Array<{ credits: number }>>`SELECT credits FROM credit_bonus WHERE subject_key = ${key} LIMIT 1`;
  return Number(rows[0]?.credits ?? 0);
}

function creditBonusKey(username: string, day: string) {
  return `user-credit-bonus:${usernameKey(username)}:${day}`;
}

/** Add today's check-in credits. A second check-in on the same day changes nothing. */
export async function claimDailyCheckin(username: string) {
  await ensureBackendSchema();
  const credits = checkinBonusCredits();
  const rows = await getDb()<Array<{ credits: number }>>`
    INSERT INTO credit_bonus (subject_key, credits, updated_at)
    VALUES (${creditBonusKey(username, shanghaiDate())}, ${credits}, NOW())
    ON CONFLICT (subject_key) DO NOTHING
    RETURNING credits
  `;
  return { claimed: rows.length > 0, credits };
}

/** First GitHub login without an Eva session: create an account named after the GitHub login. */
export async function createGithubAccount(login: string) {
  await ensureBackendSchema();
  const base = login.replace(/[^A-Za-z0-9_]/g, '').slice(0, 24) || 'github';
  const db = getDb();
  for (let attempt = 0; attempt < 20; attempt++) {
    const name = attempt === 0 ? base : `${base}${attempt + 1}`;
    if (name.length < 2) continue;
    try {
      // A random secret the account cannot type: it signs in through GitHub.
      const passwordHash = await hashPassword(randomBytes(24).toString('hex'));
      await db`
        INSERT INTO app_users (id, username, username_key, password_hash, daily_credit)
        VALUES (gen_random_uuid(), ${name}, ${usernameKey(name)}, ${passwordHash}, ${defaultDailyCredit()})
      `;
      return name;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  }
  throw new ApiError(503, '暂时无法创建账号，请稍后再试');
}

export type AuthEvent = 'login' | 'register' | 'logout' | 'admin_login' | 'github_login';

/** Keep a record of sign-in attempts. Never fails the request it belongs to. */
export async function recordAuthEvent(username: string | null, event: AuthEvent, success: boolean) {
  try {
    await ensureBackendSchema();
    await getDb()`
      INSERT INTO auth_events (username_key, event, success)
      VALUES (${usernameKey(username ?? 'unknown')}, ${event}, ${success})
    `;
  } catch (error) {
    console.warn('[auth] sign-in event was not recorded', { event, message: String(error) });
  }
}

/** Meter for a registered user on the system model. A failed write is logged and never breaks the reply. */
function creditMeterFor(key: string, username: string): CreditMeter {
  return {
    charge: (usage, model) => {
      void chargeCredit(key, username, model, usage).catch((error) => {
        console.warn('[credit] usage was not recorded', { model, message: String(error) });
      });
    },
  };
}

/** System providers that charge the user's credits for the tokens they actually use. */
function meteredSystemProviders(meter: CreditMeter, username: string): LlmProvider[] | null {
  const providers = parseLlmProviders();
  if (!providers.length) return null;
  return providers.map((provider) => ({ ...provider, meter, evaUser: username }));
}

export async function peekAskQuota(request: Request): Promise<{ state: QuotaState; setCookie?: string }> {
  await ensureBackendSchema();
  const adminSession = isAdmin(request);
  const username = appSessionUsername(request);
  if (adminSession && !username) {
    return {
      state: buildState({
        role: 'guest',
        username: null,
        creditSpent: 0,
        dailyCredit: null,
        unlimited: true,
        aiAllowed: true,
        customLlmConfigured: false,
        adminSession: true,
      }),
    };
  }
  if (username) {
    const { dailyCredit } = await loadUserQuota(username);
    const creditSpent = dailyCredit == null ? 0 : await readCreditSpent(creditSubjectKey(username, shanghaiDate()));
    const custom = await getUserLlmPublic(username);
    return {
      state: buildState({
        role: 'user',
        username,
        creditSpent,
        dailyCredit: adminSession ? null : dailyCredit,
        unlimited: adminSession || dailyCredit == null,
        aiAllowed: true,
        customLlmConfigured: custom.configured,
        adminSession,
      }),
    };
  }
  const guest = ensureGuestSession(request);
  return {
    state: buildState({
      role: 'guest',
      username: null,
      creditSpent: 0,
      dailyCredit: 0,
      unlimited: false,
      aiAllowed: false,
      customLlmConfigured: false,
      adminSession: false,
    }),
    setCookie: guest.setCookie,
  };
}

export type AskAuthorization = {
  state: QuotaState;
  setCookie?: string;
  /** null → use system parseLlmProviders() without a user (background work). Otherwise call only these providers. */
  providers: LlmProvider[] | null;
  usingCustomLlm: boolean;
};

/**
 * Gate every product-facing model call.
 * - Guest: rejected (browse-only).
 * - Admin session: system LLM, unlimited.
 * - Registered + own LLM: own LLM, Eva's credits are not charged.
 * - Registered + system LLM: may call while today's credits remain. Each response is then
 *   charged for its tokens, so a reply can cost more than the credits that were left.
 * - enforceLimit: false only checks login. The response is still charged.
 */
export async function authorizeProductAsk(
  request: Request,
  options: { enforceLimit?: boolean } = {},
): Promise<AskAuthorization> {
  const enforceLimit = options.enforceLimit !== false;
  await ensureBackendSchema();
  const adminSession = isAdmin(request);
  if (adminSession) {
    const username = appSessionUsername(request);
    const custom = username ? await getUserLlmPublic(username) : { configured: false };
    // Admin may still prefer personal LLM if configured as a registered user, but is never rate-limited.
    if (username) {
      const provider = await loadUserLlmProvider(username);
      if (provider) {
        return {
          state: buildState({
            role: 'user',
            username,
            creditSpent: 0,
            dailyCredit: null,
            unlimited: true,
            aiAllowed: true,
            customLlmConfigured: true,
            adminSession: true,
          }),
          providers: [provider],
          usingCustomLlm: true,
        };
      }
    }
    return {
      state: buildState({
        role: username ? 'user' : 'guest',
        username,
        creditSpent: 0,
        dailyCredit: null,
        unlimited: true,
        aiAllowed: true,
        customLlmConfigured: Boolean(custom.configured),
        adminSession: true,
      }),
      providers: null,
      usingCustomLlm: false,
    };
  }

  const username = appSessionUsername(request);
  if (!username) {
    const guest = ensureGuestSession(request);
    const state = buildState({
      role: 'guest',
      username: null,
      creditSpent: 0,
      dailyCredit: 0,
      unlimited: false,
      aiAllowed: false,
      customLlmConfigured: false,
      adminSession: false,
    });
    throw new AiLoginRequiredError(AI_LOGIN_REQUIRED_MESSAGE, state, guest.setCookie);
  }

  const customProvider = await loadUserLlmProvider(username);
  const { dailyCredit } = await loadUserQuota(username);
  const key = creditSubjectKey(username, shanghaiDate());
  const creditSpent = dailyCredit == null ? 0 : await readCreditSpent(key);
  const exhausted = dailyCredit != null && creditSpent >= dailyCredit;

  if (customProvider) {
    return {
      state: buildState({
        role: 'user',
        username,
        creditSpent,
        dailyCredit,
        unlimited: dailyCredit == null,
        aiAllowed: true,
        customLlmConfigured: true,
        adminSession: false,
      }),
      providers: [customProvider],
      usingCustomLlm: true,
    };
  }

  const state = buildState({
    role: 'user',
    username,
    creditSpent,
    dailyCredit,
    unlimited: dailyCredit == null,
    aiAllowed: true,
    customLlmConfigured: false,
    adminSession: false,
  });
  if (enforceLimit && exhausted) throw new QuotaError(quotaMessage('user'), state);
  return {
    state,
    providers: exhausted ? null : meteredSystemProviders(creditMeterFor(key, username), username),
    usingCustomLlm: false,
  };
}

export async function registerAccount(username: string, password: string, confirmPassword: string) {
  if (!registrationOpen()) throw new ApiError(403, REGISTRATION_CLOSED_MESSAGE);
  const nameError = validateUsername(username);
  if (nameError) throw new ApiError(400, nameError);
  const passwordError = validatePassword(password);
  if (passwordError) throw new ApiError(400, passwordError);
  if (password !== confirmPassword) throw new ApiError(400, '两次密码不一致');
  const trimmed = username.trim();
  if (process.env.APP_USERNAME && usernameKey(trimmed) === usernameKey(process.env.APP_USERNAME)) {
    throw new ApiError(409, '该用户名已被注册');
  }
  await ensureBackendSchema();
  const db = getDb();
  const passwordHash = await hashPassword(password);
  try {
    await db`
      INSERT INTO app_users (id, username, username_key, password_hash, daily_credit)
      VALUES (gen_random_uuid(), ${trimmed}, ${usernameKey(trimmed)}, ${passwordHash}, ${defaultDailyCredit()})
    `;
  } catch (error) {
    if (isUniqueViolation(error)) throw new ApiError(409, '该用户名已被注册');
    throw error;
  }
  return trimmed;
}

export async function authenticateAccount(username: string, password: string) {
  const trimmed = username.trim();
  if (!trimmed || !password) return null;
  if (validAppCredentials(trimmed, password)) {
    await ensureBackendSchema();
    const envAccount = await loadUserAccount(trimmed);
    if (envAccount && isDisabledAccount(envAccount.disabled_at)) throw new AccountDisabledError();
    return process.env.APP_USERNAME || trimmed;
  }
  await ensureBackendSchema();
  const db = getDb();
  const rows = await db<{ username: string; password_hash: string; disabled_at: string | Date | null }[]>`
    SELECT username, password_hash, disabled_at FROM app_users WHERE username_key = ${usernameKey(trimmed)} LIMIT 1
  `;
  const row = rows[0];
  if (!row) return null;
  if (!(await verifyPassword(password, row.password_hash))) return null;
  if (isDisabledAccount(row.disabled_at)) throw new AccountDisabledError();
  return row.username;
}

export async function changeAccountPassword(request: Request, currentPassword: string, newPassword: string, confirmPassword: string) {
  const username = appSessionUsername(request);
  if (!username) throw new ApiError(401, '请先登录');
  if (!currentPassword) throw new ApiError(400, '请输入当前密码');
  const passwordError = validatePassword(newPassword);
  if (passwordError) throw new ApiError(400, passwordError);
  if (newPassword !== confirmPassword) throw new ApiError(400, '两次密码不一致');
  if (currentPassword === newPassword) throw new ApiError(400, '新密码不能与当前密码相同');
  await ensureBackendSchema();
  const db = getDb();
  const rows = await db<{ password_hash: string; disabled_at: string | Date | null }[]>`
    SELECT password_hash, disabled_at FROM app_users WHERE username_key = ${usernameKey(username)} LIMIT 1
  `;
  const row = rows[0];
  if (!row) throw new ApiError(400, '当前账号不支持在此修改密码');
  if (isDisabledAccount(row.disabled_at)) throw new AccountDisabledError();
  if (!(await verifyPassword(currentPassword, row.password_hash))) throw new ApiError(403, '当前密码不正确');
  const passwordHash = await hashPassword(newPassword);
  await db`UPDATE app_users SET password_hash=${passwordHash}, updated_at=NOW() WHERE username_key=${usernameKey(username)}`;
}

export function sessionPayload(state: QuotaState) {
  return {
    githubLogin: githubOAuthConfigured(),
    authenticated: state.role === 'user',
    role: state.role,
    username: state.username,
    admin: false,
    quota: state,
  };
}

export function isProductUser(request: Request) {
  return appUserRole(request) === 'user';
}

function isUniqueViolation(error: unknown) {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: string }).code === '23505');
}
