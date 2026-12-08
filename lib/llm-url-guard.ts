import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { ApiError } from '@/lib/api';

export type SafeLlmBaseUrl = {
  href: string;
  protocol: 'http:' | 'https:';
  hostname: string;
  port: number;
  path: string;
};

function isLoopbackHost(hostname: string) {
  const host = hostname.trim().toLowerCase();
  if (host === 'localhost') return true;
  const ip = isIP(host);
  if (!ip) return false;
  if (ip === 4) return host === '127.0.0.1' || host.startsWith('127.');
  return host === '::1' || host === '0:0:0:0:0:0:0:1';
}

function isBlockedIp(address: string, allowLoopback: boolean) {
  const version = isIP(address);
  if (!version) return true;
  if (version === 4) {
    const parts = address.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return !(allowLoopback && a === 127);
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  const normalized = address.toLowerCase();
  if (normalized === '::1') return !allowLoopback;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
  if (normalized.startsWith('fe80')) return true;
  if (normalized.startsWith('ff')) return true;
  return false;
}

/** Validate a user-supplied OpenAI-compatible base URL. Rejects SSRF-prone shapes. */
export function parseSafeLlmBaseUrl(raw: string): SafeLlmBaseUrl {
  const text = raw.trim().replace(/\/$/, '');
  if (!text || text.length > 2048) throw new ApiError(400, '请填写有效的接口地址。');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ApiError(400, '接口地址格式不正确。');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ApiError(400, '接口仅支持 HTTP(S) 基础地址。');
  }
  if (url.username || url.password) {
    throw new ApiError(400, '接口地址不能包含账号密码。');
  }
  if (url.search || url.hash) {
    throw new ApiError(400, '接口地址不能包含查询参数或片段。');
  }
  const path = url.pathname || '';
  if (path.includes('..') || !/^\/[A-Za-z0-9_./-]*$/.test(path || '/')) {
    throw new ApiError(400, '接口地址路径不合法。');
  }
  const hostname = url.hostname;
  if (!hostname) throw new ApiError(400, '接口地址格式不正确。');
  const loopback = isLoopbackHost(hostname);
  if (url.protocol === 'http:' && !loopback) {
    throw new ApiError(400, '非本机接口必须使用 HTTPS。');
  }
  if (isIP(hostname) && isBlockedIp(hostname, loopback)) {
    throw new ApiError(400, '不允许连接内网、链路本地或云元数据地址。');
  }
  const port = url.port ? Number(url.port) : (url.protocol === 'https:' ? 443 : 80);
  return {
    href: `${url.protocol}//${hostname}${url.port ? `:${url.port}` : ''}${path === '/' ? '' : path}`.replace(/\/$/, ''),
    protocol: url.protocol as 'http:' | 'https:',
    hostname,
    port,
    path: path === '/' ? '' : path,
  };
}

export async function assertSafeLlmHost(hostname: string, allowLoopback: boolean) {
  if (isIP(hostname)) {
    if (isBlockedIp(hostname, allowLoopback)) {
      throw new ApiError(400, '不允许连接内网、链路本地或云元数据地址。');
    }
    return;
  }
  let addresses: string[];
  try {
    const result = await lookup(hostname, { all: true, verbatim: true });
    addresses = result.map((item) => item.address);
  } catch {
    throw new ApiError(400, '无法解析接口地址，请检查域名。');
  }
  if (!addresses.length || addresses.some((address) => isBlockedIp(address, allowLoopback))) {
    throw new ApiError(400, '不允许连接内网、链路本地或云元数据地址。');
  }
}
