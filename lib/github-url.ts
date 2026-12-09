/** Public docs page that may show the GitHub icon beside its article heading. */
export const GITHUB_ICON_DOCUMENT = '产品介绍.md';

/**
 * Normalize GITHUB_URL. Returns the trimmed URL only when it is a non-empty
 * absolute http(s) URL; anything else (empty, unset, javascript:, data:,
 * protocol-relative, relative) yields null so the icon is not rendered.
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

/**
 * GitHub link for a docs page. Only the 产品介绍 page shows the icon, and only
 * when GITHUB_URL is a valid http(s) URL. Read at request time on the server
 * (the docs page is force-dynamic), so runtime env from compose applies.
 */
export function githubIconUrlForDocument(
  documentName: string,
  env: Record<string, string | undefined> = process.env,
): string | null {
  if (documentName !== GITHUB_ICON_DOCUMENT) return null;
  return safeGithubUrl(env['GITHUB_URL']);
}

/** Split a leading ATX level-1 heading off a Markdown document so the docs page
 * can render it itself with the GitHub icon beside it. Returns null when the
 * document does not start with such a heading. */
export function splitLeadingHeading(markdown: string): { heading: string; body: string } | null {
  const match = /^\uFEFF?[ \t]*#[ \t]+(.+?)[ \t]*#*[ \t]*(?:\r?\n|$)/.exec(markdown);
  if (!match) return null;
  const heading = match[1].trim();
  if (!heading) return null;
  return { heading, body: markdown.slice(match[0].length) };
}
