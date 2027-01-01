/**
 * T-754, W2's build condition 1: the reader refuses every host of a hiring system whose reading
 * note is not `read`. No address here is opened: every page and fetcher is a fake that records.
 */
import { describe, expect, it } from 'vitest';
import type { DomSnapshot } from '../../packages/ats-core/src/dom/snapshot.js';
import { READING_NOTES, T973_SYSTEMS } from '../../packages/sources/src/ats/reading-notes.js';
import { FORM_HOSTS, postingDataPolicy, runCensus, systemPolicy } from './census.js';
import { runReader, type ReaderDeps } from './reader.js';
import { notReadDomains, notReadSystems, readingRefuses } from './reading.js';

const snap = { url: 'https://example.invalid/', title: '', controls: [] } as unknown as DomSnapshot;

function rig(): { deps: ReaderDeps; opened: string[]; asked: string[]; robots: string[] } {
  const opened: string[] = [];
  const asked: string[] = [];
  const robots: string[] = [];
  const deps: ReaderDeps = {
    page: {
      open: (url) => {
        opened.push(url);
        return Promise.resolve(snap);
      },
    },
    // The widest policy a caller could pass: the refusal must not depend on it.
    policy: { allows: () => true },
    dataPolicy: { allows: () => true },
    robots: {
      isAllowed: (url) => {
        robots.push(url.href);
        return Promise.resolve(true);
      },
    },
    limiter: { run: (_h, fn) => fn() },
    today: '2027-01-01',
    http: (url) => {
      asked.push(url);
      return Promise.resolve({ status: 404, json: {} });
    },
  };
  return { deps, opened, asked, robots };
}

const WORKDAY_FORMS = [
  'https://acme.wd5.myworkdayjobs.com/en-US/careers/job/x/apply',
  'https://wd3.myworkdaysite.com/recruiting/acme/careers/job/x',
  'https://MYWORKDAYJOBS.COM./careers',
  'https://www.workday.com/en-us/company/careers.html',
];

describe('T-754 look step: the reader and the reading notes', () => {
  it('Workday has a note that says not_read, so its hosts are refused', () => {
    expect(READING_NOTES.find((n) => n.system === 'workday')?.verdict).toBe('not_read');
    expect(notReadSystems()).toContain('workday');
    for (const raw of WORKDAY_FORMS) expect(readingRefuses(new URL(raw).hostname)).toBe('workday');
  });

  it('a system T-973 names without a note is unread, and unread is refused', () => {
    const noted = new Set(READING_NOTES.filter((n) => n.verdict === 'read').map((n) => n.system));
    expect(notReadSystems()).toEqual(T973_SYSTEMS.filter((s) => !noted.has(s)));
    expect(readingRefuses('careers-acme.icims.com')).toBe('icims');
    expect(readingRefuses('acme.jobs.personio.de')).toBe('personio');
  });

  it('a host is matched at a label boundary, and other systems are not touched', () => {
    expect(readingRefuses('notmyworkdayjobs.com')).toBeNull();
    expect(readingRefuses('myworkdayjobs.com.example.org')).toBeNull();
    expect(readingRefuses('jobs.smartrecruiters.com')).toBeNull();
    expect(readingRefuses('apply.workable.com')).toBeNull();
    expect(readingRefuses('boards.greenhouse.io')).toBeNull();
  });

  it('the reader opens nothing on a refused host, whatever policy it was given', async () => {
    const { deps, opened, asked, robots } = rig();
    const report = await runReader(
      { greenhouse: WORKDAY_FORMS, lever: WORKDAY_FORMS, ashby: WORKDAY_FORMS },
      deps,
    );
    expect(opened).toEqual([]);
    expect(asked).toEqual([]);
    // Not even robots.txt of such a host is asked for.
    expect(robots).toEqual([]);
    for (const system of ['greenhouse', 'lever', 'ashby'] as const) {
      expect(report.systems[system].refusedHost).toBe(WORKDAY_FORMS.length);
      expect(report.systems[system].forms).toBe(0);
    }
  });

  it('the census refuses the same hosts', async () => {
    const { deps, opened, robots } = rig();
    const report = await runCensus({ greenhouse: WORKDAY_FORMS, lever: [], ashby: [] }, deps);
    expect(opened).toEqual([]);
    expect(robots).toEqual([]);
    expect(report.systems.greenhouse.refusedHost).toBe(WORKDAY_FORMS.length);
  });

  it('no host list of the tool holds a host under a refused domain', () => {
    const listed = Object.values(FORM_HOSTS).flat();
    for (const host of listed) expect(readingRefuses(host)).toBeNull();
    expect(notReadDomains()).toEqual(
      expect.arrayContaining(['myworkdayjobs.com', 'myworkdaysite.com', 'workday.com']),
    );
  });

  it('the real policies refuse a refused host even for a system that lists none', () => {
    for (const raw of WORKDAY_FORMS) {
      for (const system of ['greenhouse', 'lever', 'ashby'] as const) {
        expect(systemPolicy.allows(system, new URL(raw))).toBe(false);
        expect(postingDataPolicy.allows(system, new URL(raw))).toBe(false);
      }
    }
  });
});
