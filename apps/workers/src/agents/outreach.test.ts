/** T-604 part 9a: one run's crawl budget is shared by every domain it visits (30 requests). */
import { Readable } from 'node:stream';
import { MAX_FETCHES_PER_RUN } from '@autopilot/agents';
import type { DataAccess } from '@autopilot/db';
import type { Gateway } from '@autopilot/llm-gateway';
import type { Clock, Resolver, Transport } from '@autopilot/sources';
import { describe, expect, it } from 'vitest';
import { OutreachSenderMissing, createOutreachRunDeps } from './outreach.js';

const resolve: Resolver = () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]);
const clock = (): Clock => {
  let t = 0;
  return {
    now: () => t,
    sleep: (ms) => {
      t += ms;
      return Promise.resolve();
    },
  };
};
const notFound = (): Transport & { hosts: string[] } => {
  const hosts: string[] = [];
  const t: Transport = (req) => {
    hosts.push(req.url.hostname);
    return Promise.resolve({ status: 404, headers: {}, body: Readable.from([]) });
  };
  return Object.assign(t, { hosts });
};
const noData = {
  withUserTx: () => Promise.reject(new Error('no database in this test')),
} as unknown as DataAccess;

function deps(transport: Transport, data: DataAccess = noData) {
  return createOutreachRunDeps({
    data,
    gateway: {} as Gateway,
    contactKeys: [{ version: 1, key: Buffer.from('k'.repeat(32)) }],
    userAgent: 'AutopilotBot/0.1 (+https://autopilot.example/bot)',
    optOutUrl: 'https://app.example/optout',
    transport,
    resolve,
    clock: clock(),
  });
}

describe('createOutreachRunDeps', () => {
  it('caps the whole run at 30 requests across domains, robots.txt included', async () => {
    const t = notFound();
    const d = deps(t);
    const pages: number[] = [];
    for (const domain of ['a.example', 'b.example', 'c.example', 'd.example', 'e.example']) {
      pages.push((await d.crawl(domain)).pagesRead);
    }
    expect(t.hosts).toHaveLength(MAX_FETCHES_PER_RUN);
    // Each crawl reports the requests it made; once the budget is spent a crawl reads nothing.
    expect(pages.reduce((a, b) => a + b, 0)).toBe(MAX_FETCHES_PER_RUN);
    expect(pages.at(-1)).toBe(0);
    // A fresh value is a fresh run with a fresh budget.
    const t2 = notFound();
    await deps(t2).crawl('a.example');
    expect(t2.hosts.length).toBeGreaterThan(0);
  });

  it('a crawl reaches only the domain it was asked for', async () => {
    const t = notFound();
    await deps(t).crawl('acme.example');
    expect(new Set(t.hosts)).toEqual(new Set(['acme.example']));
  });

  it('refuses to sign a note without the user’s name', async () => {
    const data = {
      withUserTx: () => Promise.resolve({ displayName: '  ', email: 'x@example.test' }),
    } as unknown as DataAccess;
    await expect(deps(notFound(), data).loadSender('u')).rejects.toBeInstanceOf(
      OutreachSenderMissing,
    );
  });

  it('needs a contact key', () => {
    expect(() =>
      createOutreachRunDeps({
        data: noData,
        gateway: {} as Gateway,
        contactKeys: [],
        userAgent: 'x',
        optOutUrl: 'https://app.example/optout',
      }),
    ).toThrow('no contact key configured');
  });
});
