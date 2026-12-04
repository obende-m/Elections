/**
 * Lists every route registered on the Express app (method + full path), read from the router itself.
 * The security sweep (tests/security-gate.test.ts) attacks each one, so a route added later is covered
 * without anyone remembering to write a test for it.
 */
import type { Express } from 'express';

export interface RouteInfo {
  method: string;
  path: string;
}

interface Layer {
  route?: { path: string; methods: Record<string, boolean> };
  name?: string;
  regexp: RegExp & { fast_slash?: boolean };
  handle: { stack?: Layer[] };
}

/** Turns an Express 4 mount regexp back into its path, e.g. /^\/(?:([^\/]+?))\/elections\/?(?=\/|$)/i → /:p/elections. */
function mountPath(layer: Layer, keys: { name: string }[]): string {
  if (layer.regexp.fast_slash) return '';
  let src = layer.regexp.source;
  src = src.replace(/^\^/, '').replace(/\\\/\?\(\?=\\\/\|\$\)$/, '').replace(/\(\?=\\\/\|\$\)$/, '');
  let i = 0;
  // Param groups appear as (?:\/([^/]+?)) or (?:([^\/]+?)) depending on the path-to-regexp version.
  src = src.replace(/\(\?:(\\\/)?\(\[\^\\?\/\]\+\?\)\)/g, (_m, slash: string | undefined) => `${slash ? '/' : ''}:${keys[i++]?.name ?? 'param'}`);
  src = src.replace(/\\\//g, '/').replace(/\\\./g, '.').replace(/\\-/g, '-');
  if (/[()[\]^$*+?|\\]/.test(src)) throw new Error(`Cannot read mount path from ${layer.regexp.source}`);
  return src;
}

function walk(stack: Layer[], prefix: string, out: RouteInfo[]) {
  for (const layer of stack) {
    if (layer.route) {
      for (const [method, on] of Object.entries(layer.route.methods)) {
        if (on && method !== '_all') out.push({ method: method.toUpperCase(), path: (prefix + layer.route.path).replace(/\/+$/, '') || '/' });
      }
    } else if (layer.name === 'router' && layer.handle.stack) {
      walk(layer.handle.stack, prefix + mountPath(layer, (layer as unknown as { keys: { name: string }[] }).keys ?? []), out);
    }
  }
}

export function listRoutes(app: Express): RouteInfo[] {
  const out: RouteInfo[] = [];
  walk((app as unknown as { _router: { stack: Layer[] } })._router.stack, '', out);
  const seen = new Set<string>();
  return out.filter((r) => {
    const k = `${r.method} ${r.path}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
