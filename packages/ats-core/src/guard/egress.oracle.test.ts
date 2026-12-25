/**
 * T-816: the guarded fetch's redirect handling as a golden table, against a fake network (no I/O).
 * Each case lists the hops the guard made (method, URL, body) and how it ended, so a change to the
 * method rewrite, the 3xx range, the redirect cap or a refusal shows up as a diff in
 * __golden__/egress.txt. Regenerate with
 * `npx vitest run --project unit packages/ats-core/src/guard/egress.oracle.test.ts -u`.
 */
import http from 'node:http';
import https from 'node:https';
import { describe, expect, it } from 'vitest';
import { resolveDeployment, type GuardLogger } from './index.js';
import {
  checkEgress,
  createGuardedFetch,
  effectiveNodeRequestUrl,
  EgressBlockedError,
  installEgressGuard,
  MAX_REDIRECTS,
} from './egress.js';

const DEV = resolveDeployment({ buildTarget: 'dev', env: { AUTOPILOT_ENV: 'dev' } });
const POLICY = { deployment: DEV, extraAllowedHosts: ['*.amazonaws.com', 'API.Example.test'] };
const FIX = 'http://127.0.0.1:4000';

function recorder() {
  const lines: string[] = [];
  const logger: GuardLogger = {
    info: (event, fields) => void lines.push(`    info ${event} ${JSON.stringify(fields)}`),
    warn: (event, fields) => void lines.push(`    warn ${event} ${JSON.stringify(fields)}`),
  };
  return { lines, logger };
}

/** A fake network: each URL path answers with the status and Location in `routes`. */
/** path -> [status, Location, 'no body' for a response without a body]. */
type Routes = Record<string, [number, string | null, 'no body'?]>;

function fakeNetwork(routes: Routes, lines: string[]) {
  return async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    let body = '-';
    if (typeof init?.body === 'string') body = init.body;
    else if (init?.body === null) body = 'null';
    else if (init?.body instanceof ReadableStream) body = 'stream';
    lines.push(`    hop ${method} ${url} body=${body} redirect=${init?.redirect ?? '-'}`);
    const [status, location, bodyless] = routes[new URL(url).pathname] ?? [200, null];
    const headers = new Headers(location === null ? {} : { location });
    const empty = bodyless === 'no body' || status === 204 || status === 304;
    return Promise.resolve(new Response(empty ? null : 'x', { status, headers }));
  };
}

async function run(
  label: string,
  routes: Routes,
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined,
  out: string[],
): Promise<void> {
  const { lines, logger } = recorder();
  const guarded = createGuardedFetch(POLICY, fakeNetwork(routes, lines), logger);
  let end: string;
  try {
    const r = await guarded(input, init);
    end = `status ${r.status}`;
  } catch (err) {
    end =
      err instanceof EgressBlockedError
        ? `blocked ${err.name}: ${err.message}`
        : `threw ${String(err)}`;
  }
  out.push(`${label}: ${end}`, ...lines);
}

describe('egress guard golden table (T-816)', () => {
  it('matches __golden__/egress.txt', async () => {
    const out: string[] = [];

    out.push('# checkEgress');
    for (const url of [
      'not a url',
      `${FIX}/x`,
      'https://boards.greenhouse.io/acme',
      'https://s3.us-east-1.amazonaws.com/b',
      'https://amazonaws.com/b',
      'https://api.example.test/v1',
      'https://example.test/v1',
    ])
      out.push(`${url}: ${JSON.stringify(checkEgress(POLICY, url))}`);
    out.push(
      `no allowlist, aws: ${JSON.stringify(checkEgress({ deployment: DEV }, 'https://s3.amazonaws.com/'))}`,
    );

    out.push('', '# redirect method rewrite (fetch spec), one hop to /done');
    for (const status of [300, 301, 302, 303, 307, 308])
      for (const method of ['GET', 'HEAD', 'POST', 'PUT'])
        await run(
          `${status} ${method}`,
          { '/start': [status, '/done'] },
          `${FIX}/start`,
          method === 'GET' || method === 'HEAD' ? { method } : { method, body: 'payload' },
          out,
        );

    out.push('', '# lower-case method and a Request object');
    await run(
      '303 post (lower case)',
      { '/start': [303, '/done'] },
      `${FIX}/start`,
      { method: 'post', body: 'p' },
      out,
    );
    await run(
      '302 Request POST',
      { '/start': [302, '/done'] },
      new Request(`${FIX}/start`, { method: 'POST', body: 'p' }),
      undefined,
      out,
    );
    await run(
      '302 URL object',
      { '/start': [302, '/done'] },
      new URL(`${FIX}/start`),
      undefined,
      out,
    );

    out.push('', '# status range and missing Location');
    for (const status of [200, 299, 304, 399, 400])
      await run(
        `status ${status} with Location`,
        { '/start': [status, '/done'] },
        `${FIX}/start`,
        undefined,
        out,
      );
    await run('302 without Location', { '/start': [302, null] }, `${FIX}/start`, undefined, out);
    // A redirect may come without a body; following it must not touch the missing stream.
    await run(
      '302 with Location and no body',
      { '/start': [302, '/done', 'no body'] },
      `${FIX}/start`,
      undefined,
      out,
    );

    out.push('', '# streamed body');
    const stream = () =>
      new ReadableStream({
        start: (c) => {
          c.enqueue(new TextEncoder().encode('s'));
          c.close();
        },
      });
    await run(
      '307 PUT stream',
      { '/start': [307, '/done'] },
      `${FIX}/start`,
      { method: 'PUT', body: stream(), duplex: 'half' } as RequestInit,
      out,
    );
    await run(
      '303 PUT stream',
      { '/start': [303, '/done'] },
      `${FIX}/start`,
      { method: 'PUT', body: stream(), duplex: 'half' } as RequestInit,
      out,
    );

    out.push('', `# redirect cap (MAX_REDIRECTS ${MAX_REDIRECTS})`);
    const chain = (n: number) => {
      const r: Record<string, [number, string | null]> = {};
      for (let i = 0; i < n; i++) r[`/h${i}`] = [302, `/h${i + 1}`];
      return r;
    };
    await run('exactly the cap', chain(MAX_REDIRECTS), `${FIX}/h0`, undefined, out);
    await run('one over the cap', chain(MAX_REDIRECTS + 1), `${FIX}/h0`, undefined, out);

    out.push('', '# refusals');
    await run('first URL refused', {}, 'https://jobs.lever.co/acme', undefined, out);
    await run('first URL unparseable', {}, 'nope', undefined, out);
    await run(
      'redirect to employer',
      { '/start': [302, 'https://jobs.ashbyhq.com/acme'] },
      `${FIX}/start`,
      undefined,
      out,
    );
    await run(
      'redirect to unknown host',
      { '/start': [302, 'https://unknown.test/x'] },
      `${FIX}/start`,
      undefined,
      out,
    );
    await run(
      'manual mode is not followed',
      { '/start': [302, 'https://jobs.ashbyhq.com/acme'] },
      `${FIX}/start`,
      { redirect: 'manual' },
      out,
    );
    await run(
      'error mode is passed through',
      { '/start': [302, '/done'] },
      `${FIX}/start`,
      { redirect: 'error' },
      out,
    );

    await expect(out.join('\n') + '\n').toMatchFileSnapshot('__golden__/egress.txt');
  });

  it('installs on every node request function, logs the install and restores them all', () => {
    const before = [globalThis.fetch, http.request, http.get, https.request, https.get];
    const { lines, logger } = recorder();
    const guard = installEgressGuard({ deployment: DEV, logger });
    try {
      expect(guard.active).toBe(true);
      expect(lines).toEqual(['    info egress.guard_installed {"env":"dev"}']);
      const calls: [string, () => unknown][] = [
        ['http.request', () => http.request('http://jobs.lever.co/')],
        ['http.get', () => http.get('http://jobs.lever.co/')],
        ['https.request', () => https.request('https://jobs.lever.co/')],
        ['https.get', () => https.get('https://jobs.lever.co/')],
      ];
      for (const [, call] of calls) expect(call).toThrow(EgressBlockedError);
      const vias = lines
        .filter((l) => l.includes('egress.blocked'))
        .map((l) => (JSON.parse(l.slice(l.indexOf('{'))) as { via: string }).via);
      expect(vias).toEqual(['node:http:', 'node:http:', 'node:https:', 'node:https:']);
      // A request with no protocol in its options takes the module's own.
      expect(() => http.request({ hostname: 'jobs.lever.co' })).toThrow(/jobs\.lever\.co/);
    } finally {
      guard.uninstall();
    }
    expect([globalThis.fetch, http.request, http.get, https.request, https.get]).toEqual(before);
  });

  it('updates the ESM named exports of node:http and node:https on install and uninstall', async () => {
    const esmHttp = await import('node:http');
    const esmHttps = await import('node:https');
    const original = [esmHttp.request, esmHttp.get, esmHttps.request, esmHttps.get];
    const { logger } = recorder();
    const guard = installEgressGuard({ deployment: DEV, logger });
    try {
      // `import { request } from 'node:http'` sees the guarded function, not the saved original.
      expect(() => esmHttp.request('http://jobs.lever.co/')).toThrow(EgressBlockedError);
      expect(() => esmHttps.get('https://jobs.lever.co/')).toThrow(EgressBlockedError);
    } finally {
      guard.uninstall();
    }
    expect([esmHttp.request, esmHttp.get, esmHttps.request, esmHttps.get]).toEqual(original);
  });

  it('reads IPv6 hosts from a URL without bracketing them twice', () => {
    expect(effectiveNodeRequestUrl(['http://[::1]:4000/x'], 'http:')).toBe('http://[::1]/');
    expect(effectiveNodeRequestUrl([{ hostname: '::1' }], 'http:')).toBe('http://[::1]/');
    expect(effectiveNodeRequestUrl([new URL('https://[::1]/')], 'http:')).toBe('https://[::1]/');
  });

  it('extra allowed hosts default to none when installing', () => {
    const { logger } = recorder();
    const guard = installEgressGuard({ deployment: DEV, logger });
    try {
      expect(() => https.request('https://s3.amazonaws.com/')).toThrow(EgressBlockedError);
    } finally {
      guard.uninstall();
    }
  });

  it('names an unparseable host in the error', () => {
    const err = new EgressBlockedError(null, 'unparseable URL');
    expect(err.message).toBe('Egress blocked outside prod: <unparseable> (unparseable URL)');
    expect(new EgressBlockedError('a.test', 'r').message).toBe(
      'Egress blocked outside prod: a.test (r)',
    );
  });
});
