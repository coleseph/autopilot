import { describe, expect, it } from 'vitest';
import { RDAP_BOOTSTRAP, createRdapLookup, parseRdap, rdapBaseFor, rdapHosts } from './rdap.js';
import { fakeTransport, tableResolver, UA } from './fakes.js';
import { createSafeFetcher } from '@autopilot/sources';

const body = (date: string, name = 'Acme Inc') =>
  JSON.stringify({
    events: [
      { eventAction: 'last changed', eventDate: '2026-01-01T00:00:00Z' },
      { eventAction: 'registration', eventDate: date },
    ],
    entities: [{ roles: ['registrant'], vcardArray: ['vcard', [['fn', {}, 'text', name]]] }],
  });

describe('RDAP bootstrap (build condition 4)', () => {
  it('names every host by its own name over https, so the egress list can list them', () => {
    const hosts = rdapHosts();
    expect(hosts.length).toBeGreaterThan(3);
    for (const [tlds, urls] of RDAP_BOOTSTRAP.services) {
      expect(tlds.every((t) => /^[a-z]+$/.test(t))).toBe(true);
      expect(urls.every((u) => u.startsWith('https://') && u.endsWith('/'))).toBe(true);
    }
    expect(hosts.every((h) => /^[a-z0-9.-]+$/.test(h))).toBe(true);
  });
  it('picks the server by top-level domain and has none for an unlisted one', () => {
    expect(rdapBaseFor('acme.com')).toBe('https://rdap.verisign.com/com/v1/');
    expect(rdapBaseFor('Acme.IO')).toBe('https://rdap.identitydigital.services/rdap/');
    expect(rdapBaseFor('acme.zz')).toBeNull();
  });
});

describe('parseRdap', () => {
  it('reads the registration date and fingerprints date plus registrant', () => {
    const a = parseRdap(JSON.parse(body('2015-03-01T00:00:00Z')));
    expect(a?.registeredAt?.toISOString()).toBe('2015-03-01T00:00:00.000Z');
    const sameAgain = parseRdap(JSON.parse(body('2015-03-01T00:00:00Z', ' ACME inc ')));
    expect(sameAgain?.fingerprint).toBe(a?.fingerprint);
    expect(
      parseRdap(JSON.parse(body('2015-03-01T00:00:00Z', 'Someone Else')))?.fingerprint,
    ).not.toBe(a?.fingerprint);
    expect(parseRdap(JSON.parse(body('2026-11-01T00:00:00Z')))?.fingerprint).not.toBe(
      a?.fingerprint,
    );
  });
  it('treats a redacted registrant as none and a record without events as undated', () => {
    expect(
      parseRdap(JSON.parse(body('2015-03-01T00:00:00Z', 'REDACTED FOR PRIVACY'))),
    ).not.toBeNull();
    expect(parseRdap({})?.registeredAt).toBeNull();
    expect(parseRdap('nope')).toBeNull();
    expect(parseRdap({ events: [{ eventAction: 1 }] })).toBeNull();
  });
});

describe('createRdapLookup', () => {
  const lookupWith = (
    answer: () => { status: number; body?: string; headers?: Record<string, string> },
  ) => {
    const transport = fakeTransport(answer);
    const fetcher = createSafeFetcher({
      transport,
      userAgent: UA,
      resolve: tableResolver(),
      allowHost: (h) => rdapHosts().includes(h),
    });
    return { transport, lookup: createRdapLookup({ userAgent: UA, fetcher }) };
  };
  it('asks only the bootstrap host, with the domain as a path parameter', async () => {
    const { transport, lookup } = lookupWith(() => ({
      status: 200,
      body: body('2015-03-01T00:00:00Z'),
    }));
    expect((await lookup('acme.com'))?.registeredAt?.getFullYear()).toBe(2015);
    expect(transport.requests[0]?.url.href).toBe(
      'https://rdap.verisign.com/com/v1/domain/acme.com',
    );
  });
  it('answers null for an unlisted top-level domain without any request, and for errors', async () => {
    const none = lookupWith(() => ({ status: 200, body: '{}' }));
    expect(await none.lookup('acme.zz')).toBeNull();
    expect(none.transport.requests).toHaveLength(0);
    expect(await lookupWith(() => ({ status: 404 })).lookup('acme.com')).toBeNull();
    expect(
      await lookupWith(() => ({ status: 200, body: 'not json' })).lookup('acme.com'),
    ).toBeNull();
  });
  it('never follows a redirect to a host outside the bootstrap list', async () => {
    const transport = fakeTransport(() => ({
      status: 302,
      headers: { location: 'https://internal.example/steal' },
    }));
    const fetcher = createSafeFetcher({
      transport,
      userAgent: UA,
      resolve: tableResolver(),
      allowHost: (h) => rdapHosts().includes(h),
    });
    expect(await createRdapLookup({ userAgent: UA, fetcher })('acme.com')).toBeNull();
    expect(transport.requests).toHaveLength(1);
  });
});
