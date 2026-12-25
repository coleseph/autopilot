/**
 * Finds the route contract for a request by method and path (T-908 section 2). Templates use the
 * contracts' `:name` segments; a segment matches one non-empty path part and nothing else, so
 * `/v1/insights/x/y` never matches `/v1/insights/:insightId`.
 */
import { routes, type RouteContract } from '@autopilot/contracts';

interface Compiled {
  readonly contract: RouteContract;
  readonly names: readonly string[];
  readonly pattern: RegExp;
}

function compile(contract: RouteContract): Compiled {
  const names: string[] = [];
  const source = contract.path
    .split('/')
    .map((part) => {
      if (!part.startsWith(':')) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      names.push(part.slice(1));
      return '([^/]+)';
    })
    .join('/');
  return { contract, names, pattern: new RegExp(`^${source}$`) };
}

const COMPILED: readonly Compiled[] = Object.values(routes as Record<string, RouteContract>).map(
  compile,
);

export interface Matched {
  readonly contract: RouteContract;
  readonly params: Record<string, string>;
}

export function matchRoute(method: string, pathname: string): Matched | null {
  for (const c of COMPILED) {
    if (c.contract.method !== method) continue;
    const m = c.pattern.exec(pathname);
    if (!m) continue;
    const params: Record<string, string> = {};
    c.names.forEach((name, i) => {
      try {
        params[name] = decodeURIComponent(m[i + 1] ?? '');
      } catch {
        params[name] = m[i + 1] ?? '';
      }
    });
    return { contract: c.contract, params };
  }
  return null;
}

/** The path matches some contract under another method (a 405, not a 501). */
export function pathExists(pathname: string): boolean {
  return COMPILED.some((c) => c.pattern.test(pathname));
}
