/**
 * Normalize GITHUB_URL. Returns the trimmed URL only when it is a non-empty
 * absolute http(s) URL; anything else (empty, unset, javascript:, data:,
 * protocol-relative, relative) yields null so the GitHub icon is not rendered.
 */
export function safeGithubUrl(raw: string | undefined | null): string | null {
  const value = (raw ?? '').trim();
  if (!value) return null;
  if (!/^https?:\/\//i.test(value)) return null;
  let parsed: URL;
  try { parsed = new URL(value); } catch { return null; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname) return null;
  return value;
}
