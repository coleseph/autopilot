import { describe, expect, it } from 'vitest';
import { boardConnectors } from '../../ats/index.js';
import { ConnectorRegistry, type SourceConnector } from '../../core/connector.js';
import { HostBudgetUnavailable } from '../../core/host-budget.js';
import { RobotsCache } from '../../core/robots.js';
import {
  CHECK_REJECT_REASONS,
  CHECK_RETRY_DAYS,
  CHECK_TRANSIENT_REASONS,
  checkCandidate,
  jobFingerprint,
  jobPrint,
  policyCheck,
  sameJobs,
} from '../checker.js';
import { fakeFetcher, type Canned } from './testing.js';

const job = (id: number, title: string, place = 'Berlin') => ({
  id,
  title,
  absolute_url: `https://boards.greenhouse.io/acme/jobs/${String(id)}`,
  updated_at: '2026-12-01T00:00:00Z',
  location: { name: place },
});
const listing = (jobs: unknown[]): Canned => ({
  body: JSON.stringify({ jobs }),
  type: 'application/json',
});

function checker(answer: (url: URL) => Canned | undefined, registry = boardConnectors()) {
  const fake = fakeFetcher((url) => answer(new URL(url)));
  return {
    log: fake.log,
    deps: {
      fetcher: fake.fetcher,
      robots: new RobotsCache(fake.fetcher, 'AutopilotBot'),
      registry,
      productToken: 'AutopilotBot',
    },
  };
}
const ACME = { key: 'ats:greenhouse:acme', url: 'https://job-boards.greenhouse.io/acme' };

describe('the checker, steps 1 to 4 (T-971 D4)', () => {
  it('step 1 turns a candidate down without any request', async () => {
    const { deps, log } = checker(() => listing([job(1, 'Engineer')]));
    const cases: [string, string, string][] = [
      ['ats:greenhouse:acme', 'https://www.linkedin.com/company/acme/jobs', 'terms'],
      ['ats:greenhouse:acme', 'https://uk.indeed.com/cmp/acme', 'terms'],
      ['ats:greenhouse:acme', 'https://www.glassdoor.co.uk/Jobs/acme', 'terms'],
      ['site:themuse.com', 'https://www.themuse.com/', 'forbidden_host'],
      ['ats:greenhouse:acme', 'https://10.0.0.5/acme', 'forbidden_host'],
      ['ats:greenhouse:acme', 'not an address', 'forbidden_host'],
      // The key no longer matches what the address gives today.
      ['ats:greenhouse:other', 'https://job-boards.greenhouse.io/acme', 'forbidden_host'],
      // A company's own careers site: no reader yet.
      ['site:acme.com', 'https://acme.com/', 'unsupported'],
    ];
    for (const [key, url, reason] of cases) {
      expect(await checkCandidate(deps, { key, url }), url).toEqual({ kind: 'rejected', reason });
    }
    // A hiring system whose reader is switched off.
    const none = new ConnectorRegistry([]);
    expect(policyCheck(none, ACME)).toEqual({ ok: false, reason: 'unsupported' });
    expect(log).toEqual([]);
  });

  it('a board with jobs is live, and only a fingerprint of its listing is kept', async () => {
    const { deps, log } = checker(() =>
      listing([job(1, 'Senior Engineer'), job(2, 'Designer', 'Remote - US')]),
    );
    const verdict = await checkCandidate(deps, ACME);
    expect(verdict).toMatchObject({ kind: 'live', source: { ats: 'greenhouse', slug: 'acme' } });
    if (verdict.kind !== 'live') throw new Error('unreachable');
    expect([...verdict.jobs]).toEqual(['senior engineer|berlin', 'designer|remote us']);
    // One request: the documented public API, which needs no robots.txt read.
    expect(log).toHaveLength(1);
    expect(new URL(log[0] ?? '').host).toBe('boards-api.greenhouse.io');
  });

  it('each failure ends in its reason', async () => {
    const run = async (answer: Canned) => checkCandidate(checker(() => answer).deps, ACME);
    expect(await run(listing([]))).toEqual({ kind: 'rejected', reason: 'no_jobs' });
    expect(await run({ status: 404, body: '{}' })).toEqual({
      kind: 'rejected',
      reason: 'not_live',
    });
    expect(await run({ status: 410, body: '{}' })).toEqual({
      kind: 'rejected',
      reason: 'not_live',
    });
    // A server error or a page that is not the listing may pass: try again.
    expect(await run({ status: 503, body: 'x' })).toEqual({ kind: 'retry', reason: 'not_live' });
    expect(await run({ body: '<html>maintenance</html>' })).toEqual({
      kind: 'retry',
      reason: 'not_live',
    });
  });

  it('a bot check is an answer: one request, no second try with anything changed', async () => {
    const { deps, log } = checker(() => ({
      status: 403,
      body: '<html><title>Just a moment...</title><div id="cf-challenge-running"></div></html>',
    }));
    expect(await checkCandidate(deps, ACME)).toEqual({ kind: 'rejected', reason: 'bot_check' });
    expect(log).toHaveLength(1);
  });

  it('a source read as pages needs a robots.txt that can be read and allows it', async () => {
    const greenhouse = boardConnectors().forAts('greenhouse');
    if (greenhouse === undefined) throw new Error('no greenhouse reader');
    const crawled: SourceConnector = { ...greenhouse, mode: 'crawl' };
    const registry = new ConnectorRegistry([crawled]);
    const run = (robots: Canned | 'throw') =>
      checkCandidate(
        checker((url) => {
          if (url.pathname !== '/robots.txt') return listing([job(1, 'Engineer')]);
          if (robots === 'throw') throw new Error('socket hang up');
          return robots;
        }, registry).deps,
        ACME,
      );
    const text = (body: string): Canned => ({ body, type: 'text/plain' });
    expect(await run(text('User-agent: *\nDisallow: /acme\n'))).toEqual({
      kind: 'rejected',
      reason: 'robots_disallowed',
    });
    expect(await run({ status: 503 })).toEqual({ kind: 'retry', reason: 'robots_unreadable' });
    expect(await run({ body: '\u0000PNG', type: 'image/png' })).toEqual({
      kind: 'retry',
      reason: 'robots_unreadable',
    });
    expect(await run('throw')).toEqual({ kind: 'retry', reason: 'robots_unreadable' });
  });

  it('the shared budget being down is not a verdict: the candidate keeps its place', async () => {
    const fetcher = () => Promise.reject(new HostBudgetUnavailable());
    const deps = {
      fetcher,
      robots: new RobotsCache(fetcher, 'AutopilotBot'),
      registry: boardConnectors(),
      productToken: 'AutopilotBot',
    };
    await expect(checkCandidate(deps, ACME)).rejects.toBeInstanceOf(HostBudgetUnavailable);
  });

  it('the retry and reason lists are the design’s', () => {
    expect(CHECK_RETRY_DAYS).toEqual([1, 3, 7]);
    for (const r of CHECK_TRANSIENT_REASONS) expect(CHECK_REJECT_REASONS).toContain(r);
  });
});

describe('the same jobs under another address (T-971 D4 step 5)', () => {
  const prints = (titles: string[]) =>
    jobFingerprint(titles.map((title) => ({ title, location: 'Berlin' })));
  const ten = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'].map((x) => `Engineer ${x}`);

  it('ignores case, punctuation and spacing', () => {
    expect(jobPrint('Senior  Engineer, Platform (m/f/d)', ' Berlin,  DE ')).toBe(
      jobPrint('senior engineer platform m f d', 'berlin de'),
    );
    expect(jobFingerprint([{ title: ' ', location: null }]).size).toBe(0);
  });

  it('nine of ten jobs shared is the same company; seven of ten is not', () => {
    expect(sameJobs(prints(ten), prints([...ten.slice(0, 9), 'Other']))).toBe(true);
    // 8 shared of 12 distinct = 0.67.
    expect(sameJobs(prints(ten), prints([...ten.slice(0, 8), 'X', 'Y']))).toBe(false);
    expect(sameJobs(prints(ten), prints(ten.slice(0, 8)))).toBe(true);
  });

  it('two shared jobs prove nothing, however small the boards', () => {
    expect(sameJobs(prints(['A', 'B']), prints(['A', 'B']))).toBe(false);
    expect(sameJobs(prints(['A', 'B', 'C']), prints(['A', 'B', 'C']))).toBe(true);
    expect(sameJobs(new Set(), new Set())).toBe(false);
  });
});
