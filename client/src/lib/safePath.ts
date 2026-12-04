/**
 * Returns `path` only if it is a path inside this app ("/admin/..."), else `fallback`. Guards every
 * redirect target that is not a literal, so a crafted value ("//evil.test", "/\evil.test",
 * "https://...") can never send someone off-site, whatever the router version does with it.
 */
export function safeInternalPath(path: unknown, fallback: string): string {
  if (typeof path !== 'string') return fallback;
  if (!path.startsWith('/') || path.startsWith('//')) return fallback;
  if (path.includes('\\')) return fallback;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(path)) return fallback;
  return path;
}
