/** T-966 test 2: control checks with a fake resolver and transport (DNS, file, refusals). */
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { controlValue } from '@autopilot/core';
import type { Resolver, Transport, TransportRequest } from '@autopilot/sources';
import { describe, expect, it } from 'vitest';
import { checkDns, checkFile, createControlFetcher } from './control.js';
import { WORKER_EGRESS_HOSTS } from '../main.js';
import { parseRdap, rdapBaseFor, RDAP_HOSTS } from './rdap.js';

const UA = 'AutopilotBot/1.0 (+https://autopilot.example/bot)';
const TOKEN = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const HASH = createHash('sha256').update(TOKEN).digest();
const PUBLIC: Resolver = () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]);

interface Reply {
  status: number;
  headers?: Record<string, string>;
  body?: Buffer;
}
function transport(answer: (u: URL) => Reply | 'hang'): Transport & { seen: string[] } {
  const seen: string[] = [];
  const t = ((req: TransportRequest) => {
    seen.push(req.url.href);
    const r = answer(req.url);
    if (r === 'hang')
      return new Promise((_, reject) => {
        req.signal.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    return Promise.resolve({
      status: r.status,
      headers: r.headers ?? {},
      body: Readable.from(r.body === undefined ? [] : [r.body]),
    });
  }) as Transport & { seen: string[] };
  t.seen = seen;
  return t;
}
const ok = (text: string): Reply => ({ status: 200, body: Buffer.from(text) });
const fetcher = (t: Transport, resolve: Resolver = PUBLIC) =>
  createControlFetcher('acme.com', { userAgent: UA, transport: t, resolve });
const file = (f: ReturnType<typeof fetcher>) => checkFile('acme.com', HASH, f);

describe('T-966 test 2: DNS control', () => {
  it('passes with the token in a TXT record and fails without it', async () => {
    const good = () => Promise.resolve(['v=spf1 -all', controlValue(TOKEN)]);
    expect(await checkDns('acme.com', HASH, good)).toBe('pass');
    const wrong = () => Promise.resolve([controlValue('ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ')]);
    expect(await checkDns('acme.com', HASH, wrong)).toBe('fail');
  });
  it('asks for the verify label under the domain', async () => {
    const names: string[] = [];
    await checkDns('acme.com', HASH, (n) => {
      names.push(n);
      return Promise.resolve([]);
    });
    expect(names).toEqual(['_autopilot-verify.acme.com']);
  });
  it('no record is a failure, a resolver error says nothing', async () => {
    const none = () => Promise.reject(Object.assign(new Error('x'), { code: 'ENOTFOUND' }));
    const down = () => Promise.reject(Object.assign(new Error('x'), { code: 'ETIMEOUT' }));
    expect(await checkDns('acme.com', HASH, none)).toBe('fail');
    expect(await checkDns('acme.com', HASH, down)).toBe('unavailable');
  });
});

describe('T-966 test 2: file control', () => {
  it('passes with the token in the well-known file', async () => {
    const t = transport(() => ok(`${controlValue(TOKEN)}\n`));
    expect(await file(fetcher(t))).toBe('pass');
    expect(t.seen).toEqual(['https://acme.com/.well-known/autopilot-verify.txt']);
  });
  it('fails on a wrong token and on a 404', async () => {
    expect(await file(fetcher(transport(() => ok('autopilot-verify=nope'))))).toBe('fail');
    expect(await file(fetcher(transport(() => ({ status: 404 }))))).toBe('fail');
  });
  it('follows a redirect inside the domain and refuses one that leaves it', async () => {
    const inside = transport((u) =>
      u.hostname === 'acme.com'
        ? {
            status: 301,
            headers: { location: 'https://www.acme.com/.well-known/autopilot-verify.txt' },
          }
        : ok(controlValue(TOKEN)),
    );
    expect(await file(fetcher(inside))).toBe('pass');
    const off = transport(() => ({ status: 302, headers: { location: 'https://evil.example/x' } }));
    expect(await file(fetcher(off))).toBe('fail');
    expect(off.seen).toHaveLength(1);
  });
  it('refuses more than two redirects', async () => {
    const loop = transport(() => ({ status: 302, headers: { location: 'https://acme.com/a' } }));
    expect(await file(fetcher(loop))).toBe('fail');
    expect(loop.seen.length).toBeLessThanOrEqual(3);
  });
  it('refuses a private address and a rebind to one, and connects to the checked address', async () => {
    const t = transport(() => ok(controlValue(TOKEN)));
    const priv: Resolver = () => Promise.resolve([{ address: '10.0.0.5', family: 4 }]);
    expect(await file(fetcher(t, priv))).toBe('fail');
    const mixed: Resolver = () =>
      Promise.resolve([
        { address: '93.184.216.34', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ]);
    expect(await file(fetcher(t, mixed))).toBe('fail');
    expect(t.seen).toEqual([]);
    // Resolved once per hop: a second answer is never asked for, so a rebind cannot change it.
    let calls = 0;
    const once: Resolver = () => {
      calls += 1;
      return Promise.resolve([{ address: '93.184.216.34', family: 4 }]);
    };
    expect(await file(fetcher(t, once))).toBe('pass');
    expect(calls).toBe(1);
  });
  it('refuses a body over 1 KiB', async () => {
    const big = transport(() => ok(`${controlValue(TOKEN)}\n${'x'.repeat(2000)}`));
    expect(await file(fetcher(big))).toBe('fail');
  });
  it('a timeout is unavailable, never a pass', async () => {
    const f = createControlFetcher('acme.com', {
      userAgent: UA,
      transport: transport(() => 'hang'),
      resolve: PUBLIC,
    });
    const started = Date.now();
    const res = await checkFile('acme.com', HASH, f, AbortSignal.timeout(50));
    expect(res).not.toBe('pass');
    expect(Date.now() - started).toBeLessThan(6000);
  });
});

describe('T-966 RDAP', () => {
  it('knows only the bootstrap hosts, and they are all in the egress list', () => {
    expect(rdapBaseFor('acme.com')).toBe('https://rdap.verisign.com/com/v1/');
    expect(rdapBaseFor('acme.zzz')).toBeNull();
    for (const h of RDAP_HOSTS) expect(WORKER_EGRESS_HOSTS as readonly string[]).toContain(h);
  });
  it('fingerprints the registrant and creation date and flags a young domain', () => {
    const body = (fn: string, date: string) =>
      JSON.stringify({
        objectClassName: 'domain',
        events: [{ eventAction: 'registration', eventDate: date }],
        entities: [{ roles: ['registrant'], vcardArray: ['vcard', [['fn', {}, 'text', fn]]] }],
      });
    const now = new Date('2026-12-26T00:00:00Z');
    const a = parseRdap(body('Acme Inc', '2015-01-01T00:00:00Z'), now);
    const b = parseRdap(body('Someone Else', '2015-01-01T00:00:00Z'), now);
    expect(a?.isNew).toBe(false);
    expect(a?.fingerprint).not.toBe(b?.fingerprint);
    expect(parseRdap(body('Acme Inc', '2026-12-01T00:00:00Z'), now)?.isNew).toBe(true);
    expect(parseRdap('{"objectClassName":"nameserver"}', now)).toBeNull();
    expect(parseRdap('not json', now)).toBeNull();
  });
});
