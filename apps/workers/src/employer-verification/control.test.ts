import { describe, expect, it } from 'vitest';
import type { Resolver } from '@autopilot/sources';
import {
  checkDnsControl,
  checkFileControl,
  fileFetcherFor,
  hashClaimToken,
  tokensIn,
} from './control.js';
import { fakeTransport, OTHER_TOKEN, record, TOKEN, tableResolver, UA } from './fakes.js';

const HASH = hashClaimToken(TOKEN);

describe('tokensIn', () => {
  it('finds well-formed tokens and nothing else', () => {
    expect(tokensIn(`v=spf1 -all ${record(TOKEN)}`)).toEqual([TOKEN]);
    expect(tokensIn('autopilot-verify=short')).toEqual([]);
    expect(tokensIn(`autopilot-verify=${TOKEN}EXTRA`)).toEqual([]);
  });
});

describe('T-966 AC 4: DNS control (E2)', () => {
  it('passes when a TXT record under _autopilot-verify holds the claim token', async () => {
    const asked: string[] = [];
    const resolveTxt = (name: string): Promise<string[][]> => {
      asked.push(name);
      return Promise.resolve([['v=spf1 -all'], [record(TOKEN.slice(0, 20)), TOKEN.slice(20)]]);
    };
    // A record split into 255-byte strings is joined before it is read.
    const joined = (name: string) =>
      resolveTxt(name).then(() => [[record(TOKEN.slice(0, 20)), TOKEN.slice(20)]]);
    expect(await checkDnsControl('acme.com', HASH, joined)).toEqual({ passed: true, code: 'pass' });
    await checkDnsControl('acme.com', HASH, resolveTxt);
    expect(asked[0]).toBe('_autopilot-verify.acme.com');
  });
  it('fails on another organisation’s token, an empty answer and a resolver error', async () => {
    expect(
      await checkDnsControl('acme.com', HASH, () => Promise.resolve([[record(OTHER_TOKEN)]])),
    ).toEqual({
      passed: false,
      code: 'token_mismatch',
    });
    expect(await checkDnsControl('acme.com', HASH, () => Promise.resolve([['v=spf1']]))).toEqual({
      passed: false,
      code: 'no_record',
    });
    const enodata = Object.assign(new Error('x'), { code: 'ENODATA' });
    expect((await checkDnsControl('acme.com', HASH, () => Promise.reject(enodata))).code).toBe(
      'no_record',
    );
    expect(
      (await checkDnsControl('acme.com', HASH, () => Promise.reject(new Error('boom')))).code,
    ).toBe('unreachable');
  });
});

describe('T-966 AC 4: file control (E2) through the narrowed fetcher', () => {
  const fetcherFor = (
    answer: Parameters<typeof fakeTransport>[0],
    resolve: Resolver = tableResolver(),
  ) => {
    const transport = fakeTransport(answer);
    return { transport, fetcherFor: fileFetcherFor({ userAgent: UA, resolve, transport }) };
  };
  const ok = () => ({ status: 200, body: `${record(TOKEN)}\n` });

  it('passes on the well-known file over https and asks for exactly that URL', async () => {
    const { transport, fetcherFor: f } = fetcherFor(ok);
    expect(await checkFileControl('acme.com', HASH, f)).toEqual({ passed: true, code: 'pass' });
    expect(transport.requests[0]?.url.href).toBe(
      'https://acme.com/.well-known/autopilot-verify.txt',
    );
  });
  it('fails on a missing token, a wrong token and a non-200', async () => {
    expect(
      (
        await checkFileControl(
          'acme.com',
          HASH,
          fetcherFor(() => ({ status: 200, body: 'hello' })).fetcherFor,
        )
      ).code,
    ).toBe('no_record');
    expect(
      (
        await checkFileControl(
          'acme.com',
          HASH,
          fetcherFor(() => ({ status: 200, body: record(OTHER_TOKEN) })).fetcherFor,
        )
      ).code,
    ).toBe('token_mismatch');
    expect(
      (await checkFileControl('acme.com', HASH, fetcherFor(() => ({ status: 404 })).fetcherFor))
        .code,
    ).toBe('bad_status');
  });
  it('follows a redirect inside the claimed domain and refuses one that leaves it', async () => {
    const inside = fetcherFor((req) =>
      req.url.hostname === 'acme.com'
        ? {
            status: 301,
            headers: { location: 'https://www.acme.com/.well-known/autopilot-verify.txt' },
          }
        : ok(),
    );
    expect((await checkFileControl('acme.com', HASH, inside.fetcherFor)).passed).toBe(true);
    const off = fetcherFor(() => ({
      status: 302,
      headers: { location: 'https://evil.example/x.txt' },
    }));
    expect(await checkFileControl('acme.com', HASH, off.fetcherFor)).toEqual({
      passed: false,
      code: 'refused',
    });
    expect(off.transport.requests).toHaveLength(1);
  });
  it('refuses a redirect to http, to another port, and never follows https to http', async () => {
    for (const location of [
      'http://www.acme.com/.well-known/autopilot-verify.txt',
      'https://www.acme.com:8443/.well-known/autopilot-verify.txt',
    ]) {
      const hop = fetcherFor(() => ({ status: 301, headers: { location } }));
      expect(await checkFileControl('acme.com', HASH, hop.fetcherFor)).toEqual({
        passed: false,
        code: 'refused',
      });
      expect(hop.transport.requests).toHaveLength(1);
    }
  });
  it('allows two redirects and refuses a third', async () => {
    let hop = 0;
    const loop = fetcherFor(() => {
      hop += 1;
      return { status: 302, headers: { location: `https://h${String(hop)}.acme.com/x` } };
    });
    expect((await checkFileControl('acme.com', HASH, loop.fetcherFor)).code).toBe('refused');
    expect(loop.transport.requests).toHaveLength(3);
  });
  it('refuses a private address and a body over 1 KiB', async () => {
    const priv = fetcherFor(ok, tableResolver({ 'acme.com': ['10.0.0.5'] }));
    expect(await checkFileControl('acme.com', HASH, priv.fetcherFor)).toEqual({
      passed: false,
      code: 'refused',
    });
    expect(priv.transport.requests).toHaveLength(0);
    const big = fetcherFor(() => ({ status: 200, body: `${record(TOKEN)}${' '.repeat(2000)}` }));
    expect((await checkFileControl('acme.com', HASH, big.fetcherFor)).code).toBe('refused');
  });
  it('gives up on a domain that never answers, after the deadline', async () => {
    const hang = (req: { signal: AbortSignal }) =>
      new Promise<never>((_resolve, reject) => {
        req.signal.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    const f = fileFetcherFor({
      userAgent: UA,
      resolve: tableResolver(),
      transport: hang,
      timeoutMs: 20,
    });
    expect(await checkFileControl('acme.com', HASH, f)).toEqual({
      passed: false,
      code: 'unreachable',
    });
  });
  it('D8: a DNS rebind between check and connect cannot reach an internal address', async () => {
    // The resolver answers public once and private after; the fetcher resolves once per hop and
    // connects to the address it checked, so the second answer is never used.
    let calls = 0;
    const rebinding: Resolver = () => {
      calls += 1;
      const address = calls === 1 ? '93.184.216.34' : '169.254.169.254';
      return Promise.resolve([{ address, family: 4 }]);
    };
    const { transport, fetcherFor: f } = fetcherFor(ok, rebinding);
    expect((await checkFileControl('acme.com', HASH, f)).passed).toBe(true);
    expect(calls).toBe(1);
    expect(transport.requests.map((r) => r.address.address)).toEqual(['93.184.216.34']);
  });
  it('D8: a redirect hop that resolves to a private address is refused before any connection', async () => {
    let calls = 0;
    const rebinding: Resolver = () => {
      calls += 1;
      return Promise.resolve([{ address: calls === 1 ? '93.184.216.34' : '10.1.2.3', family: 4 }]);
    };
    const { transport, fetcherFor: f } = fetcherFor(
      () => ({ status: 302, headers: { location: 'https://www.acme.com/x' } }),
      rebinding,
    );
    expect((await checkFileControl('acme.com', HASH, f)).code).toBe('refused');
    expect(transport.requests).toHaveLength(1);
  });
});
