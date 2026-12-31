/**
 * T-822 (F-47): one bad posting never blocks a board. For every board connector, a listing of 99
 * good postings and one bad one stores at least the 99, and the bad one is repaired or set aside
 * with a reason. A listing that is mostly unreadable fails the board instead.
 */
import { describe, expect, it } from 'vitest';
import { SHAPE_CHANGED } from '../../core/scheduler.js';
import {
  BAD,
  CASES,
  good,
  helpers,
  HUGE,
  refresh,
  WITH_DETAIL,
  WITH_LINK,
  WITH_PAY,
  type Entry,
} from './bad-posting.rig.js';

describe.each(CASES)('T-822 AC 1: one bad posting on a $ats board', (c) => {
  const { withBad, stored, aside, expectGoodStored } = helpers(c);

  it('stores all 100 when nothing is wrong, with nothing set aside', async () => {
    const run = await refresh(c, [...good(c), c.entry(BAD)]);
    expectGoodStored(run);
    expect(run.jobs).toHaveLength(100);
    expect(run.quarantined).toEqual([]);
    expect(run.outcome).not.toHaveProperty('quarantined');
    expect(run.outcome).not.toHaveProperty('repaired');
  });

  it('sets aside a posting with an empty title, with the field path and no text', async () => {
    const run = await refresh(c, withBad({ [c.titleKey]: '' }));
    expectGoodStored(run);
    expect(stored(run)).toBeUndefined();
    expect(aside(run)).toEqual({
      sourceKey: `${c.ats}_api`,
      externalId: c.id(BAD),
      reason: 'entry_unreadable',
      path: c.titleKey,
    });
    expect(run.outcome).toMatchObject({ status: 'ok', jobs: 99, quarantined: 1 });
  });

  it('cuts a 301-character title at a word and stores the posting', async () => {
    const long = `${'Senior Staff Engineer '.repeat(13)}Platform Infrastructure`;
    expect(long.length).toBeGreaterThan(300);
    const run = await refresh(c, withBad({ [c.titleKey]: long }));
    expectGoodStored(run);
    const job = stored(run);
    expect(job?.title.length).toBeLessThanOrEqual(300);
    expect(long.startsWith(job?.title ?? '?')).toBe(true);
    expect(job?.title.endsWith(' ')).toBe(false);
    expect(run.outcome).toMatchObject({ jobs: 100, repaired: 1, repairs: { title_cut: 1 } });
  });

  it('sets aside a posting whose entry has an unknown shape', async () => {
    const run = await refresh(c, withBad(c.brokenShape));
    expectGoodStored(run);
    expect(aside(run)).toMatchObject({
      reason: 'entry_unreadable',
      path: Object.keys(c.brokenShape)[0],
    });
  });

  it('fails the board, storing nothing, when most of the listing is unreadable', async () => {
    const entries = [
      ...good(c, 4),
      ...Array.from({ length: 6 }, (_, i) => ({ ...c.entry(600 + i), ...c.brokenShape })),
    ];
    const run = await refresh(c, entries);
    expect(run.outcome).toEqual({
      status: 'failed',
      error: SHAPE_CHANGED,
      reason: 'shape_changed',
    });
    expect(run.jobs).toEqual([]);
  });

  it('does not fail a small board for four unreadable postings', async () => {
    const entries = [
      ...good(c, 2),
      ...Array.from({ length: 4 }, (_, i) => ({ ...c.entry(600 + i), ...c.brokenShape })),
    ];
    const run = await refresh(c, entries);
    expect(run.outcome).toMatchObject({ status: 'ok', jobs: 2, quarantined: 4 });
  });

  it('fails the board when the envelope itself is unreadable', async () => {
    const run = await refresh(c, 'not a list' as unknown as Entry[]);
    expect(run.outcome.status).toBe('failed');
  });
});

describe.each(WITH_LINK)('T-822 AC 1: an http careers link on a $ats board', (c) => {
  const { withBad, stored, expectGoodStored } = helpers(c);

  it('upgrades an http careers link when the host answers on https', async () => {
    const key = c.linkKey ?? '';
    const run = await refresh(c, withBad({ [key]: 'http://careers.acme.test/jobs/1' }), {
      httpsAnswers: true,
    });
    expectGoodStored(run);
    expect(stored(run)?.canonicalUrl).toBe('https://careers.acme.test/jobs/1');
    expect(run.outcome).toMatchObject({ jobs: 100, repaired: 1 });
    expect(run.outcome).toHaveProperty('repairs.link_upgraded');
  });

  it("falls back to the hiring system's own page when the host does not answer on https", async () => {
    const key = c.linkKey ?? '';
    const run = await refresh(c, withBad({ [key]: 'http://careers.acme.test/jobs/1' }));
    expectGoodStored(run);
    const url = stored(run)?.canonicalUrl ?? '';
    expect(url.startsWith('https://')).toBe(true);
    expect(new URL(url).host).not.toBe('careers.acme.test');
    expect(run.outcome).toMatchObject({ jobs: 100, repairs: { link_replaced: 1 } });
  });

  it.each([
    'http://www.linkedin.com/jobs/view/1',
    'https://www.linkedin.com/jobs/view/1',
    'https://uk.indeed.com/viewjob?jk=1',
    'http://www.glassdoor.com/job-listing/1',
  ])("stores the hiring system's own page in place of %s", async (link) => {
    const key = c.linkKey ?? '';
    // Even a probe that would say yes is not asked about these sites.
    const run = await refresh(c, withBad({ [key]: link }), { httpsAnswers: true });
    expectGoodStored(run);
    const job = stored(run);
    const host = new URL(job?.canonicalUrl ?? '').hostname;
    expect(/linkedin|indeed|glassdoor/u.test(host)).toBe(false);
    expect(job?.applyUrl ?? '').not.toMatch(/linkedin|indeed|glassdoor/u);
    expect(run.outcome).toMatchObject({ jobs: 100, repairs: { link_replaced: 1 } });
  });

  const NEVER = /linkedin|indeed|glassdoor/u;

  it('sends no request to LinkedIn for an http link there (the real probe)', async () => {
    const key = c.linkKey ?? '';
    const run = await refresh(c, withBad({ [key]: 'http://www.linkedin.com/jobs/view/123' }), {
      realProbe: true,
      page: (url) => (NEVER.test(url.hostname) ? { status: 200 } : null),
    });
    expectGoodStored(run);
    expect(run.hosts.filter((h) => NEVER.test(h))).toEqual([]);
    expect(NEVER.test(new URL(stored(run)?.canonicalUrl ?? '').hostname)).toBe(false);
    expect(run.outcome).toMatchObject({ jobs: 100, repairs: { link_replaced: 1 } });
  });

  it('does not follow a redirect to Indeed (the real probe)', async () => {
    const key = c.linkKey ?? '';
    const run = await refresh(c, withBad({ [key]: 'http://careers.acme.test/jobs/1' }), {
      realProbe: true,
      page: (url) => {
        if (url.pathname === '/robots.txt') return { status: 404 };
        if (url.hostname === 'careers.acme.test')
          return { status: 302, headers: { location: 'https://uk.indeed.com/viewjob?jk=1' } };
        return NEVER.test(url.hostname) ? { status: 200 } : null;
      },
    });
    expectGoodStored(run);
    expect(run.hosts).toContain('careers.acme.test');
    expect(run.hosts.filter((h) => NEVER.test(h))).toEqual([]);
    expect(new URL(stored(run)?.canonicalUrl ?? '').hostname).not.toBe('careers.acme.test');
    expect(run.outcome).toMatchObject({ jobs: 100, repairs: { link_replaced: 1 } });
  });
});

describe.each(WITH_PAY)('T-822 AC 1: pay on a $ats board', (c) => {
  const { withBad, stored, expectGoodStored } = helpers(c);

  it('stores a posting with an absurd pay figure, without the pay', async () => {
    const run = await refresh(c, withBad(c.hugePay ?? {}), {
      detail: (id) => (id === c.id(BAD) ? c.hugePayDetail : undefined),
    });
    expectGoodStored(run);
    const job = stored(run);
    expect(job).toBeDefined();
    expect(job).not.toHaveProperty('compMin');
    expect(job).not.toHaveProperty('compMax');
    expect(job).not.toHaveProperty('compCurrency');
    if (c.hugePayDetail === undefined) {
      expect(run.outcome).toMatchObject({ jobs: 100, repairs: { pay_dropped: 1 } });
      return;
    }
    // T-821: pay that comes from the detail is checked when the detail is read, with the same rule.
    expect(run.detailCallsInRefresh).toBe(0);
    expect(run.details.get(c.id(BAD))).toMatchObject({
      kind: 'read',
      columns: { pay: {} },
      payDropped: true,
    });
    expect(run.details.get(c.id(0))).toMatchObject({ kind: 'read', payDropped: false });
  });

  it('T-822 AC 2: keeps a yearly salary of 2,400,000,000 rupiah', async () => {
    const scale = (v: unknown): unknown =>
      JSON.parse(
        JSON.stringify(v)
          .replaceAll(String(HUGE * 100 + 100), '250000000000')
          .replaceAll(String(HUGE * 100), '240000000000')
          .replaceAll(String(HUGE + 1), '2500000000')
          .replaceAll(String(HUGE), '2400000000'),
      );
    const run = await refresh(c, withBad(scale(c.hugePay ?? {}) as Entry), {
      detail: (id) => (id === c.id(BAD) ? scale(c.hugePayDetail) : undefined),
    });
    expectGoodStored(run);
    expect(run.outcome).not.toHaveProperty('repaired');
    if (c.hugePayDetail === undefined) {
      expect(stored(run)).toMatchObject({
        compMin: 2_400_000_000,
        compMax: 2_500_000_000,
        compCurrency: 'IDR',
      });
      return;
    }
    expect(run.details.get(c.id(BAD))).toMatchObject({
      kind: 'read',
      columns: { pay: { min: 2_400_000_000, max: 2_500_000_000, currency: 'IDR' } },
      payDropped: false,
    });
  });
});

describe.each(WITH_DETAIL)('T-822 AC 1: an unreadable detail on a $ats board', (c) => {
  const { stored, expectGoodStored } = helpers(c);

  it('keeps the list data of a posting whose detail has an unknown shape', async () => {
    const run = await refresh(c, [...good(c), c.entry(BAD)], {
      detail: (id) => (id === c.id(BAD) ? { questions: 'none', location: 7 } : undefined),
    });
    expectGoodStored(run);
    expect(stored(run)?.title).toBe(`Engineer ${String(BAD)}`);
    // T-821: the listing is stored before any detail is asked for, so an unreadable detail cannot
    // cost the posting or the board; the detail loop counts it and tries again later.
    expect(run.outcome).toMatchObject({ jobs: 100, details: 100 });
    expect(run.detailCallsInRefresh).toBe(0);
    expect(run.details.get(c.id(BAD))).toEqual({ kind: 'unreadable' });
    expect(run.details.get(c.id(0))?.kind).toBe('read');
  });
});
