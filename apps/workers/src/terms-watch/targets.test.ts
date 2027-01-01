import { rdapHosts } from '../employer-verification/rdap.js';
import { TERMS_REGISTER } from '@autopilot/core';
import { describe, expect, it } from 'vitest';
import { entryKey, TERMS_WATCH_HOSTS, termsWatchHosts, termsWatchTargets } from './targets.js';
import { WORKER_EGRESS_HOSTS } from '../main.js';

describe('terms watcher targets (T-953)', () => {
  it('fetches each distinct terms page once and names the entries on it', () => {
    const targets = termsWatchTargets();
    expect(targets.map((t) => t.url).sort()).toEqual(
      [...new Set(TERMS_REGISTER.map((e) => e.termsUrl))].sort(),
    );
    const keys = targets.flatMap((t) => t.entries.map((e) => e.key)).sort();
    expect(keys).toEqual(TERMS_REGISTER.map(entryKey).sort());
  });

  it('two entries on one page share one fetch', () => {
    const [first] = TERMS_REGISTER;
    if (first === undefined) throw new Error('empty register');
    const shared = [first, { ...first, employer: 'acme' }];
    const targets = termsWatchTargets(shared);
    expect(targets).toHaveLength(1);
    expect(targets[0]?.entries.map((e) => e.key)).toEqual([first.system, `${first.system}/acme`]);
  });

  it('the allowed hosts are exactly the hosts of the register pages', () => {
    expect([...TERMS_WATCH_HOSTS]).toEqual(termsWatchHosts());
    expect(TERMS_WATCH_HOSTS).toEqual(
      [...new Set(TERMS_REGISTER.map((e) => new URL(e.termsUrl).hostname))].sort(),
    );
  });

  it('the worker egress list gains no host beyond the register pages', () => {
    for (const host of TERMS_WATCH_HOSTS) expect(WORKER_EGRESS_HOSTS).toContain(host);
    const extra = WORKER_EGRESS_HOSTS.filter((h) => !TERMS_WATCH_HOSTS.includes(h));
    expect(extra).toEqual([
      'api.anthropic.com',
      'api.voyageai.com',
      'oauth2.googleapis.com',
      'gmail.googleapis.com',
      'api.stripe.com',
      'api.workos.com',
      '*.amazonaws.com',
      // T-966: the RDAP servers of the employer verifier, by name, from its checked-in bootstrap.
      ...rdapHosts(),
      // T-971: the URL index of the index finder (see source-finder/jobs.test.ts).
      'index.commoncrawl.org',
    ]);
  });

  it('no watched host is a site that is never automated', () => {
    for (const host of TERMS_WATCH_HOSTS) expect(host).not.toMatch(/linkedin|indeed|glassdoor/u);
  });
});
