/**
 * Web performance budgets (T-813, F-34). The numbers come from the production build's own
 * manifests, so a route that grows fails here instead of on a phone. Pure functions plus the small
 * amount of file reading they need; `e2e/budget.test.ts` is the check and its self-test.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { gzipSync } from 'node:zlib';

export type Metric = 'firstLoadJsBytes' | 'largestChunkBytes' | 'serverApiCalls';
export const METRICS: readonly Metric[] = [
  'firstLoadJsBytes',
  'largestChunkBytes',
  'serverApiCalls',
];

/** A raised limit must say why; a limit above `baseline * (1 + HEADROOM)` without one is refused. */
export const HEADROOM = 0.1;

export interface Raise {
  readonly metric: Metric;
  readonly limit: number;
  readonly reason: string;
}

export interface RouteGroup {
  /** The app-router page keys of the group, as in `server/app/**\/page_client-reference-manifest.js`. */
  readonly pages: readonly string[];
  /** A URL that renders the page, for the API-call count. */
  readonly url: string;
  /** What the build measured when the budget was set. */
  readonly baseline: Readonly<Record<Metric, number>>;
  readonly limits: Readonly<Record<Metric, number>>;
  readonly raises?: readonly Raise[];
}

export interface BudgetFile {
  readonly note: string;
  readonly groups: Readonly<Record<string, RouteGroup>>;
  /** Throttled phone timing, in milliseconds (median of three loads). */
  readonly timing: {
    readonly profile: string;
    readonly reason: string;
    readonly pages: Readonly<Record<string, number>>;
  };
}

export interface Measured {
  readonly firstLoadJsBytes: number;
  readonly largestChunkBytes: number;
  readonly chunks: readonly string[];
}

function manifestOf(dist: string, page: string): Record<string, unknown> {
  const rel = page.replace(/^\//, '');
  const file = join(
    dist,
    'server',
    'app',
    rel.replace(/\/page$/, ''),
    'page_client-reference-manifest.js',
  );
  const sandbox: { __RSC_MANIFEST?: Record<string, Record<string, unknown>> } = {};
  runInNewContext(readFileSync(file, 'utf8'), { globalThis: sandbox });
  const entry = sandbox.__RSC_MANIFEST?.[page];
  if (!entry) throw new Error(`no client manifest for ${page} in ${file}`);
  return entry;
}

/** Every `.js` file the first load of one page fetches: the shared shell plus its own chunks. */
export function chunksOf(dist: string, page: string): string[] {
  const build = JSON.parse(readFileSync(join(dist, 'build-manifest.json'), 'utf8')) as {
    polyfillFiles: string[];
    rootMainFiles: string[];
  };
  const files = new Set<string>([...build.polyfillFiles, ...build.rootMainFiles]);
  const modules = manifestOf(dist, page).clientModules as Record<string, { chunks: string[] }>;
  for (const m of Object.values(modules))
    for (const c of m.chunks) if (c.endsWith('.js')) files.add(c);
  return [...files].sort();
}

/** Transfer size (gzip) is what a phone pays; the budget file counts that. */
export function measureRoute(dist: string, pages: readonly string[]): Measured {
  const chunks = [...new Set(pages.flatMap((p) => chunksOf(dist, p)))].sort();
  const sizes = chunks.map((c) => gzipSync(readFileSync(join(dist, decodeURIComponent(c)))).length);
  return {
    firstLoadJsBytes: sizes.reduce((a, b) => a + b, 0),
    largestChunkBytes: Math.max(0, ...sizes),
    chunks,
  };
}

/** The limit in force: the file's, which must be within headroom of the baseline or carry a reason. */
export function limitProblems(name: string, g: RouteGroup): string[] {
  const out: string[] = [];
  for (const metric of METRICS) {
    const limit = g.limits[metric];
    const ceiling = Math.ceil(g.baseline[metric] * (1 + HEADROOM));
    if (limit <= ceiling) continue;
    const raise = g.raises?.find((r) => r.metric === metric && r.limit === limit);
    if (!raise || raise.reason.trim().length < 10)
      out.push(
        `${name}.${metric}: limit ${String(limit)} is above baseline +10% (${String(ceiling)}) and has no reason`,
      );
  }
  return out;
}

/** Problems for one group: each measured value above its limit. */
export function overBudget(
  name: string,
  measured: Readonly<Record<Metric, number>>,
  limits: Readonly<Record<Metric, number>>,
): string[] {
  return METRICS.filter((m) => measured[m] > limits[m]).map(
    (m) => `${name}.${m}: ${String(measured[m])} is over the budget of ${String(limits[m])}`,
  );
}
