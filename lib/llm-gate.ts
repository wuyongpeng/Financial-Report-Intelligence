import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseLlmProviders, selectPinnedProviders, type LlmProvider } from './llm-providers';
import { extractModelUsage } from './credit';
import { createPiiRedactor, redactMessageContent } from './pii';
import { formatLlmCallError, formatLlmHttpError } from './llm-error';

type LockPayload = { pid: number; at: number };

const STALE_MS = 20 * 60 * 1000;
const SLOT_WAIT_MS = 4 * 60 * 1000;
const LOCK_HEARTBEAT_MS = 15_000;
const MAX_RETRY_DELAY_MS = 60_000;

export class LlmSlotBusyError extends Error {
  constructor(message = 'LLM 槽位占用') {
    super(message);
    this.name = 'LlmSlotBusyError';
  }
}

export function isLlmSlotBusyError(error: unknown) {
  return error instanceof LlmSlotBusyError || (error instanceof Error && error.name === 'LlmSlotBusyError');
}

let tail: Promise<unknown> = Promise.resolve();

/**
 * Lane model (keeps 问答 real-time while 智析 runs concurrently):
 * - `interactive` (chat/问答) only ever uses slot 0, so it can never be starved by背景智析.
 * - `background` (自动智析) uses slots 1..totalSlots-1. Pass `slots = verdictLimit + 1`.
 * Default `slots = 1` keeps the historical single-in-flight behaviour for every existing caller.
 */
export type LlmLane = 'interactive' | 'background';
export type LlmSlotOptions = { slots?: number; lane?: LlmLane };

export const LLM_INTERACTIVE_SLOT = 0;

function baseLockPath() {
  return process.env.LLM_GATE_FILE || join(process.cwd(), '.data', 'llm-gate.lock');
}

function lockPath(slot = LLM_INTERACTIVE_SLOT) {
  const base = baseLockPath();
  return slot <= 0 ? base : `${base}.${slot}`;
}

/** Slot indexes a lane may occupy, in acquire order. */
export function laneSlots(lane: LlmLane, slots = 1): number[] {
  const total = Math.max(1, Math.floor(slots));
  if (lane === 'interactive') return [LLM_INTERACTIVE_SLOT];
  if (total <= 1) return [LLM_INTERACTIVE_SLOT];
  return Array.from({ length: total - 1 }, (_, i) => i + 1);
}

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function pidAlive(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readLock(file: string): LockPayload | null {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as LockPayload;
    if (!Number.isFinite(raw.pid) || !Number.isFinite(raw.at)) return null;
    return { pid: raw.pid, at: raw.at };
  } catch {
    return null;
  }
}

function lockIsStale(file: string, now = Date.now()) {
  const lock = readLock(file);
  if (!lock) return true;
  if (now - lock.at > STALE_MS) return true;
  if (lock.pid !== process.pid && !pidAlive(lock.pid)) return true;
  return false;
}

function tryCreateLock(file: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ pid: process.pid, at: Date.now() })}\n`, { flag: 'wx' });
}

/** Try every slot this lane owns once; returns the acquired slot index or null. */
function tryAcquireAnySlot(slots: number[]): number | null {
  for (const slot of slots) {
    const file = lockPath(slot);
    try {
      tryCreateLock(file);
      return slot;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw error;
      if (lockIsStale(file)) {
        try { unlinkSync(file); } catch { /* raced */ }
        try {
          tryCreateLock(file);
          return slot;
        } catch { /* someone else took the reclaimed slot */ }
      }
    }
  }
  return null;
}

async function acquireFileLock(
  signal?: AbortSignal,
  maxWaitMs = SLOT_WAIT_MS,
  options: LlmSlotOptions = {},
): Promise<number> {
  const slots = laneSlots(options.lane ?? 'interactive', options.slots);
  const started = Date.now();
  const budget = Number.isFinite(maxWaitMs) && maxWaitMs > 0 ? maxWaitMs : SLOT_WAIT_MS;
  while (Date.now() - started < budget) {
    if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const slot = tryAcquireAnySlot(slots);
    if (slot !== null) return slot;
    await sleep(120 + Math.floor(Math.random() * 80), signal);
  }
  if (budget < SLOT_WAIT_MS) throw new LlmSlotBusyError();
  throw new Error('LLM 排队超时');
}

function releaseFileLock(slot = LLM_INTERACTIVE_SLOT) {
  const file = lockPath(slot);
  const lock = readLock(file);
  if (lock && lock.pid !== process.pid) return;
  try { unlinkSync(file); } catch { /* already gone */ }
}

function touchFileLock(slot = LLM_INTERACTIVE_SLOT) {
  const file = lockPath(slot);
  const lock = readLock(file);
  if (!lock || lock.pid !== process.pid) return;
  try {
    writeFileSync(file, `${JSON.stringify({ pid: process.pid, at: Date.now() })}\n`);
  } catch {
    /* lock file raced */
  }
}

/** Delay before retrying a 429/503. attempt is 0-based. */
export function llmRetryDelayMs(attempt: number, retryAfterHeader: string | null | undefined, now = Date.now()) {
  const header = retryAfterHeader?.trim() ?? '';
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(Math.max(seconds * 1000, 200), MAX_RETRY_DELAY_MS);
    const until = Date.parse(header);
    if (Number.isFinite(until)) return Math.min(Math.max(until - now, 200), MAX_RETRY_DELAY_MS);
  }
  const exp = Math.min(MAX_RETRY_DELAY_MS, 2000 * 2 ** Math.max(0, attempt));
  return exp;
}

export function shouldRetryLlmStatus(status: number) {
  return status === 429;
}

/** After same-provider 429 retries, switch vendor on these statuses. */
export function shouldFailoverLlmStatus(status: number) {
  return status === 401 || status === 403 || status === 408 || status === 429 || status >= 500;
}

const STICKY_MS = 3 * 60 * 1000;
let stickyId: string | null = null;
let stickyUntil = 0;

export function resetLlmProviderState() {
  stickyId = null;
  stickyUntil = 0;
}

function rememberSuccess(provider: LlmProvider) {
  stickyId = provider.id;
  stickyUntil = Date.now() + STICKY_MS;
}

function orderedProviders() {
  const all = parseLlmProviders();
  if (!stickyId || Date.now() > stickyUntil) return all;
  const index = all.findIndex((item) => item.id === stickyId);
  if (index <= 0) return all;
  return [...all.slice(index), ...all.slice(0, index)];
}

function payloadFor(provider: LlmProvider, body: unknown, includeStreamUsage = false) {
  const base = body && typeof body === 'object' && !Array.isArray(body)
    ? { ...(body as Record<string, unknown>) }
    : {};
  // A metered streaming reply needs the final usage chunk to charge the right credits.
  const streamOptions = includeStreamUsage && base.stream === true && base.stream_options == null
    ? { stream_options: { include_usage: true } }
    : {};
  // Text the user wrote is redacted here for every provider, including a user's own model.
  const messages = Array.isArray(base.messages) ? base.messages : null;
  if (messages) {
    const redact = createPiiRedactor();
    base.messages = messages.map((message) => {
      if (!message || typeof message !== 'object') return message;
      const item = message as Record<string, unknown>;
      return { ...item, content: redactMessageContent(item.content, redact) };
    });
  }
  return { ...base, ...streamOptions, model: provider.model };
}

/** Keep only enough of the tail to find the usage object of a finished response. */
const METER_TAIL_CHARS = 262_144;

/**
 * Pass the response through unchanged and charge the provider's meter once the body has
 * been read. A body that is cancelled early has no usage and is not charged.
 */
function meterResponse(response: Response, provider: LlmProvider): Response {
  if (!provider.meter || !response.ok || !response.body) return response;
  const meter = provider.meter;
  const decoder = new TextDecoder();
  const recent: string[] = [];
  let recentChars = 0;
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const text = decoder.decode(chunk, { stream: true });
      recent.push(text);
      recentChars += text.length;
      while (recentChars > METER_TAIL_CHARS) recentChars -= recent.shift()!.length;
      controller.enqueue(chunk);
    },
    flush() {
      recent.push(decoder.decode());
      const usage = extractModelUsage(recent.join(''));
      if (usage) meter.charge(usage, provider.model);
      else console.warn('[credit] response carried no usage, nothing was charged', { provider: provider.id, model: provider.model });
    },
  }));
  const headers = new Headers(response.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

function providerTimeoutMs(timeoutMs: number, isLast: boolean) {
  if (isLast) return timeoutMs;
  const raw = Number(process.env.LLM_FAILOVER_TIMEOUT_MS);
  if (!Number.isFinite(raw) || raw <= 0) return timeoutMs;
  return Math.min(timeoutMs, Math.max(raw, 1000));
}

async function sendAttempts(
  provider: LlmProvider,
  body: unknown,
  options: { signal?: AbortSignal; timeoutMs: number; maxAttempts?: number; keepAbortAlive?: boolean },
  includeStreamUsage: boolean,
): Promise<Response> {
  const url = `${provider.baseUrl}/chat/completions`;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (provider.apiKey) headers.authorization = `Bearer ${provider.apiKey}`;
  if (provider.evaUser) headers['x-eva-user'] = provider.evaUser;
  const payload = JSON.stringify(payloadFor(provider, body, includeStreamUsage));
  const maxAttempts = Math.min(Math.max(options.maxAttempts ?? 5, 1), 5);
  let last: Response | undefined;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (options.signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onAbort);
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    const release = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    };
    try {
      last = await fetch(url, { method: 'POST', signal: controller.signal, headers, body: payload, redirect: 'error' });
    } catch (error) {
      release();
      throw error;
    }
    if (!shouldRetryLlmStatus(last.status) || attempt === maxAttempts - 1) {
      if (options.keepAbortAlive && last.ok) {
        // Headers arrived; do not kill the body on the fetch timer. Parent signal still aborts TTFT.
        clearTimeout(timer);
        options.signal?.addEventListener('abort', release, { once: true });
        return last;
      }
      release();
      return last;
    }
    release();
    const wait = llmRetryDelayMs(attempt, last.headers.get('retry-after')) + Math.floor(Math.random() * 400);
    console.warn('[llm] rate limited, backing off', { provider: provider.id, status: last.status, wait, attempt: attempt + 1 });
    await last.text().catch(() => '');
    await sleep(wait, options.signal);
  }
  return last!;
}

function isStreamingRequest(body: unknown) {
  return Boolean(body && typeof body === 'object' && !Array.isArray(body) && (body as { stream?: unknown }).stream === true);
}

async function fetchFromProvider(
  provider: LlmProvider,
  body: unknown,
  options: { signal?: AbortSignal; timeoutMs: number; maxAttempts?: number; keepAbortAlive?: boolean },
): Promise<Response> {
  const includeStreamUsage = Boolean(provider.meter && isStreamingRequest(body));
  const response = await sendAttempts(provider, body, options, includeStreamUsage);
  // Some OpenAI-compatible endpoints reject stream_options. Retry once without it.
  if (includeStreamUsage && (response.status === 400 || response.status === 422)) {
    await response.body?.cancel().catch(() => undefined);
    console.warn('[llm] stream_options rejected, retrying without it', { provider: provider.id, status: response.status });
    return meterResponse(await sendAttempts(provider, body, options, false), provider);
  }
  return meterResponse(response, provider);
}

export async function fetchChatCompletionsFrom(
  provider: LlmProvider,
  body: unknown,
  options: { signal?: AbortSignal; timeoutMs: number; maxAttempts?: number; keepAbortAlive?: boolean },
) {
  return fetchFromProvider(provider, body, options);
}

/**
 * Hold one LLM slot across this process and other local processes sharing the lock files.
 * `interactive` keeps the historical single-file, in-order behaviour; `background` fans out
 * over the extra slots so 自动智析 can run N-way concurrent without blocking 问答.
 */
export async function withLlmSlot<T>(
  fn: () => Promise<T>,
  signal?: AbortSignal,
  acquireTimeoutMs?: number,
  options: LlmSlotOptions = {},
): Promise<T> {
  if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
  const lane = options.lane ?? 'interactive';
  const body = async () => {
    if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const slot = await acquireFileLock(signal, acquireTimeoutMs, options);
    const beat = setInterval(() => touchFileLock(slot), LOCK_HEARTBEAT_MS);
    beat.unref?.();
    try {
      return await fn();
    } finally {
      clearInterval(beat);
      releaseFileLock(slot);
    }
  };
  // Background lanes must not serialize behind each other, otherwise concurrency is a no-op.
  if (lane === 'background') return body();
  const run = tail.then(body);
  tail = run.then(() => undefined, () => undefined);
  return run;
}

export async function fetchChatCompletions(
  body: unknown,
  options: { signal?: AbortSignal; timeoutMs?: number; modelId?: string; providers?: import('./llm-providers').LlmProvider[] | null } = {},
): Promise<Response> {
  const providers = options.providers?.length
    ? options.providers
    : (selectPinnedProviders(parseLlmProviders(), options.modelId) ?? orderedProviders());
  if (!providers.length) throw new Error('LLM_BASE_URL is not configured');
  const timeoutMs = options.timeoutMs ?? 60_000;
  let last: Response | undefined;
  let lastError: unknown;
  for (let index = 0; index < providers.length; index++) {
    const provider = providers[index];
    const isLast = index === providers.length - 1;
    try {
      last = await fetchFromProvider(provider, body, {
        signal: options.signal,
        timeoutMs: providerTimeoutMs(timeoutMs, isLast),
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      lastError = error;
      console.warn('[llm] provider failed', { provider: provider.id, message: String(error) });
      if (isLast) throw error;
      continue;
    }
    if (last.ok) {
      rememberSuccess(provider);
      if (index > 0) console.warn('[llm] using fallback provider', { provider: provider.id, model: provider.model });
      return last;
    }
    if (!shouldFailoverLlmStatus(last.status) || isLast) return last;
    console.warn('[llm] failover', { from: provider.id, status: last.status, next: providers[index + 1]?.id });
    await last.text().catch(() => '');
  }
  if (last) return last;
  throw lastError ?? new Error('LLM_BASE_URL is not configured');
}

export type LlmProbeResult = {
  id: string;
  model: string;
  host: string;
  ok: boolean;
  latencyMs: number;
  status?: number;
  reply?: string;
  error?: string;
};

function providerHost(item: LlmProvider) {
  try {
    return new URL(item.baseUrl).host;
  } catch {
    return item.baseUrl;
  }
}

function flattenModelText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(flattenModelText).join('');
  if (value && typeof value === 'object') {
    const item = value as Record<string, unknown>;
    if (typeof item.text === 'string') return item.text;
    if (typeof item.content === 'string') return item.content;
  }
  return '';
}

function visibleAssistantText(text: string) {
  const stripped = text.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, ' ');
  if (/<think\b/i.test(stripped)) return '';
  return stripped.replace(/\s+/g, ' ').trim();
}

/** Visible reply for a connectivity ping. Reasoning/think-only still counts as connected. */
export function extractProbeReply(raw: string): { connected: boolean; reply: string } {
  try {
    const payload = JSON.parse(raw) as {
      choices?: Array<{
        text?: unknown;
        message?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown };
      }>;
    };
    const choice = payload.choices?.[0];
    const message = choice?.message;
    const content = flattenModelText(message?.content ?? choice?.text);
    const reasoning = flattenModelText(message?.reasoning_content ?? message?.reasoning);
    const connected = Boolean(content.replace(/\s+/g, '').trim() || reasoning.replace(/\s+/g, '').trim());
    return { connected, reply: visibleAssistantText(content) };
  } catch {
    const reply = visibleAssistantText(raw);
    return { connected: Boolean(reply), reply };
  }
}

/** Direct per-provider ping. Does not take the global LLM slot so it can diagnose a stuck queue. */
export async function probeLlmProvider(provider: LlmProvider, timeoutMs = 12_000): Promise<LlmProbeResult> {
  const meta = { id: provider.id, model: provider.model, host: providerHost(provider) };
  const started = Date.now();
  const body = {
    temperature: 0,
    max_tokens: 64,
    messages: [{ role: 'user', content: '直接回复ok' }],
  };
  try {
    const response = await fetchFromProvider(provider, body, { timeoutMs, maxAttempts: 1 });
    const latencyMs = Date.now() - started;
    const raw = await response.text();
    if (!response.ok) {
      return { ...meta, ok: false, latencyMs, status: response.status, error: formatLlmHttpError(response.status, raw) };
    }
    const extracted = extractProbeReply(raw);
    if (!extracted.connected) {
      return { ...meta, ok: false, latencyMs, status: response.status, error: '模型返回空内容' };
    }
    return { ...meta, ok: true, latencyMs, status: response.status, reply: extracted.reply.slice(0, 80) || undefined };
  } catch (error) {
    return { ...meta, ok: false, latencyMs: Date.now() - started, error: formatLlmCallError(error) };
  }
}

export async function probeLlmProviders(timeoutMs = 12_000): Promise<LlmProbeResult[]> {
  return Promise.all(parseLlmProviders().map((provider) => probeLlmProvider(provider, timeoutMs)));
}
