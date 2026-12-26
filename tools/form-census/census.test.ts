/** T-958: classification, counting, sampling, politeness and the read-only surface, on fixtures only. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { DomSnapshot, SnapshotControl } from '../../packages/ats-core/src/dom/snapshot.js';
import { type Fetcher } from '../../packages/sources/src/core/fetcher.js';
import { HostLimiter } from '../../packages/sources/src/core/politeness.js';
import { RobotsCache } from '../../packages/sources/src/core/robots.js';
import {
  CensusReport,
  SYSTEMS,
  certificationsOf,
  employerOf,
  readForm,
  runCensus,
  sampleSpread,
  systemPolicy,
  type CensusPolicy,
  type CensusSystem,
  type ReadOnlyPage,
} from './census.js';

const control = (over: Partial<SnapshotControl> = {}): SnapshotControl => ({
  selector: '#a',
  tag: 'input',
  type: 'text',
  name: 'a',
  id: 'a',
  label: 'First name',
  groupLabel: '',
  optionValue: '',
  options: [],
  required: false,
  maxLength: null,
  autocomplete: '',
  accept: '',
  visible: true,
  invalid: false,
  empty: true,
  formId: '',
  ...over,
});

const snap = (over: Partial<DomSnapshot> = {}): DomSnapshot => ({
  url: 'https://example.test/apply',
  title: 'Apply',
  controls: [control()],
  buttons: [],
  frames: [],
  challengeMarkers: [],
  headings: [],
  alerts: [],
  ...over,
});

const passive = snap({
  challengeMarkers: ['grecaptcha-badge'],
});
const interactive = snap({
  frames: [
    { src: 'https://www.google.com/recaptcha/api2/anchor', title: 'reCAPTCHA', visible: true },
  ],
});

describe('T-958 reading one form', () => {
  it('T-958 AC 4: tells no check, a passive one and an interactive one apart, and names the kind', () => {
    expect(readForm(snap())).toMatchObject({ check: 'none', kinds: [] });
    expect(readForm(passive)).toMatchObject({ check: 'passive', kinds: ['recaptcha'] });
    expect(readForm(interactive)).toMatchObject({ check: 'interactive', kinds: ['recaptcha'] });
  });

  it('T-955: counts a field that certifies the application and one about AI use', () => {
    const accuracy = control({
      tag: 'input',
      type: 'checkbox',
      label: 'I certify that the information provided in this application is true and complete',
    });
    const ai = control({
      tag: 'select',
      type: 'select-one',
      label: 'Did you use AI tools to complete this application?',
    });
    expect(certificationsOf(snap({ controls: [control()] }))).toEqual({
      accuracy: false,
      aiUse: false,
    });
    expect(certificationsOf(snap({ controls: [accuracy] }))).toEqual({
      accuracy: true,
      aiUse: false,
    });
    expect(certificationsOf(snap({ controls: [accuracy, ai] }))).toEqual({
      accuracy: true,
      aiUse: true,
    });
    // A plain text input is never a certification, whatever its label says.
    expect(
      certificationsOf(snap({ controls: [control({ type: 'text', label: accuracy.label })] })),
    ).toEqual({ accuracy: false, aiUse: false });
  });
});

describe('T-958 the sample', () => {
  const urls = Array.from(
    { length: 60 },
    (_, i) => `https://boards.example.test/emp${String(i % 12)}/jobs/${String(i)}`,
  );

  it('spreads over employers, repeats from a seed and never picks one twice', () => {
    const a = sampleSpread(urls, 24, 7);
    expect(a).toEqual(sampleSpread(urls, 24, 7));
    expect(new Set(a).size).toBe(24);
    // 24 postings from 12 employers: every employer is drawn exactly twice.
    const per = new Map<string, number>();
    for (const u of a) per.set(employerOf(u), (per.get(employerOf(u)) ?? 0) + 1);
    expect([...per.values()].every((n) => n === 2)).toBe(true);
    expect(sampleSpread(urls, 24, 8)).not.toEqual(a);
  });

  it('returns what there is when the list is shorter than asked', () => {
    expect(sampleSpread(urls.slice(0, 5), 200, 1)).toHaveLength(5);
    expect(sampleSpread([], 10, 1)).toEqual([]);
  });
});

/** The unit pages are on made-up hosts, so these tests let every host through; systemPolicy has its own tests. */
const anyHost: CensusPolicy = { allows: () => true };

function rig(pages: Record<string, DomSnapshot | null>, robotsTxt = '') {
  const opened: string[] = [];
  const page: ReadOnlyPage = {
    open: (url) => {
      opened.push(url);
      const s = pages[url];
      return s === undefined ? Promise.reject(new Error('timeout')) : Promise.resolve(s);
    },
  };
  const fetcher: Fetcher = (req) =>
    Promise.resolve({
      status: robotsTxt === '' ? 404 : 200,
      url: req.url,
      notModified: false,
      headers: {},
      body: Buffer.from(robotsTxt),
      redirects: [],
    });
  const starts: number[] = [];
  let now = 0;
  const clock = {
    now: () => now,
    sleep: (ms: number) => {
      now += ms;
      return Promise.resolve();
    },
  };
  const limiter = new HostLimiter({ maxConcurrent: 1, minIntervalMs: 5000 }, clock);
  const timed: ReadOnlyPage = {
    open: (url, system) => {
      starts.push(now);
      return page.open(url, system);
    },
  };
  const deps = {
    page: timed,
    policy: anyHost,
    robots: new RobotsCache(fetcher, 'AutopilotBot', clock),
    limiter,
    today: '2026-12-26',
  };
  return { deps, opened, starts };
}

const none: Record<CensusSystem, string[]> = { greenhouse: [], lever: [], ashby: [] };

describe('T-958 the census', () => {
  it('T-958 AC 4: reports sample size and the three shares per system, with the date, and no URL', async () => {
    const urls = {
      ...none,
      greenhouse: [
        'https://g.test/a/1',
        'https://g.test/b/2',
        'https://g.test/c/3',
        'https://g.test/d/4',
      ],
      lever: ['https://l.test/a/1'],
    };
    const r = rig({
      'https://g.test/a/1': snap(),
      'https://g.test/b/2': passive,
      'https://g.test/c/3': interactive,
      'https://g.test/d/4': snap({ controls: [] }),
      'https://l.test/a/1': passive,
    });
    const report = await runCensus(urls, r.deps);
    expect(CensusReport.parse(report)).toEqual(report);
    expect(report.generatedOn).toBe('2026-12-26');
    expect(report.systems.greenhouse).toMatchObject({
      sampled: 4,
      forms: 3,
      noForm: 1,
      none: 1,
      passive: 1,
      interactive: 1,
      noneShare: 0.333,
      passiveShare: 0.333,
      interactiveShare: 0.333,
      kinds: { recaptcha: { passive: 1, interactive: 1 } },
    });
    expect(report.systems.lever).toMatchObject({
      sampled: 1,
      forms: 1,
      passive: 1,
      passiveShare: 1,
    });
    expect(report.systems.ashby).toMatchObject({ sampled: 0, forms: 0, noneShare: 0 });
    // Counts and kinds only: nothing in the report names a posting, an employer or a field.
    const text = JSON.stringify(report);
    expect(text).not.toMatch(/g\.test|l\.test|First name/u);
    expect(Object.keys(report.systems).sort()).toEqual([...SYSTEMS].sort());
  });

  it('counts pages that fail to load and never lets one stop the run', async () => {
    const r = rig({ 'https://g.test/a/1': snap() });
    const report = await runCensus(
      {
        ...none,
        greenhouse: ['https://g.test/a/1', 'https://g.test/gone/2', 'not a url', 'ftp://g.test/x'],
      },
      r.deps,
    );
    expect(report.systems.greenhouse).toMatchObject({ sampled: 4, forms: 1, failed: 3 });
  });

  it('respects robots.txt: a disallowed page is never opened', async () => {
    const r = rig(
      { 'https://g.test/a/1': snap(), 'https://g.test/private/2': snap() },
      'User-agent: *\nDisallow: /private/\n',
    );
    const report = await runCensus(
      { ...none, greenhouse: ['https://g.test/a/1', 'https://g.test/private/2'] },
      r.deps,
    );
    expect(r.opened).toEqual(['https://g.test/a/1']);
    expect(report.systems.greenhouse).toMatchObject({ sampled: 2, skippedRobots: 1, forms: 1 });
  });

  it('keeps one request at a time per host and at least the interval apart', async () => {
    const r = rig({
      'https://g.test/a/1': snap(),
      'https://g.test/b/2': snap(),
      'https://g.test/c/3': snap(),
    });
    await runCensus(
      { ...none, greenhouse: ['https://g.test/a/1', 'https://g.test/b/2', 'https://g.test/c/3'] },
      r.deps,
    );
    expect(r.starts.slice(1).map((t, i) => t - (r.starts[i] ?? 0))).toEqual([5000, 5000]);
  });
});

describe('T-958 AC 2: only the system own pages (policy)', () => {
  const ok = (system: CensusSystem, url: string) => systemPolicy.allows(system, new URL(url));

  it('allows https pages under the system own domains, and nothing else', () => {
    expect(ok('greenhouse', 'https://boards.greenhouse.io/acme/jobs/1')).toBe(true);
    expect(ok('greenhouse', 'https://job-boards.greenhouse.io/acme/jobs/1')).toBe(true);
    expect(ok('lever', 'https://jobs.lever.co/acme/1/apply')).toBe(true);
    expect(ok('ashby', 'https://jobs.ashbyhq.com/acme/1/application')).toBe(true);
    // Another system's domain, a lookalike, a different scheme and a bare host are all refused.
    expect(ok('lever', 'https://boards.greenhouse.io/acme/jobs/1')).toBe(false);
    expect(ok('greenhouse', 'https://evilgreenhouse.io/x')).toBe(false);
    expect(ok('greenhouse', 'https://greenhouse.io.evil.test/x')).toBe(false);
    expect(ok('greenhouse', 'http://boards.greenhouse.io/acme/jobs/1')).toBe(false);
    expect(ok('greenhouse', 'https://example.com/x')).toBe(false);
  });

  it('allows only the exact application-form hosts, not other hosts of the same system', () => {
    expect(ok('greenhouse', 'https://boards.eu.greenhouse.io/acme/jobs/1')).toBe(true);
    expect(ok('lever', 'https://jobs.eu.lever.co/acme/1')).toBe(true);
    // Sign-in and account hosts, a sub-host and look-alikes are refused, even on the same domain.
    expect(ok('greenhouse', 'https://my.greenhouse.io/users/sign_in')).toBe(false);
    expect(ok('greenhouse', 'https://app.greenhouse.io/sign_in')).toBe(false);
    expect(ok('greenhouse', 'https://greenhouse.io/')).toBe(false);
    expect(ok('greenhouse', 'https://x.boards.greenhouse.io/acme')).toBe(false);
    expect(ok('greenhouse', 'https://greenhouse.io.evil.com/jobs')).toBe(false);
    expect(ok('lever', 'https://hire.lever.co/login')).toBe(false);
    expect(ok('lever', 'https://lever.co/')).toBe(false);
    expect(ok('lever', 'https://jobs.lever.co.evil.com/acme')).toBe(false);
    expect(ok('ashby', 'https://app.ashbyhq.com/signin')).toBe(false);
    // The port and the user part of a URL do not change which host it is.
    expect(ok('greenhouse', 'https://boards.greenhouse.io@my.greenhouse.io/x')).toBe(false);
  });

  it('never allows LinkedIn, Indeed or Glassdoor, under any system', () => {
    for (const system of SYSTEMS) {
      for (const url of [
        'https://www.linkedin.com/jobs/view/1',
        'https://www.indeed.com/viewjob?jk=1',
        'https://www.glassdoor.com/job-listing/1',
        'https://de.glassdoor.co.uk/x',
      ]) {
        expect(ok(system, url), `${system} ${url}`).toBe(false);
      }
    }
  });

  it('a refused URL is counted and never contacted: no robots.txt fetch, no page', async () => {
    const r = rig({});
    const report = await runCensus(
      { ...none, greenhouse: ['https://www.linkedin.com/jobs/view/1', 'https://example.com/x'] },
      { ...r.deps, policy: systemPolicy },
    );
    expect(report.systems.greenhouse).toMatchObject({
      sampled: 2,
      refusedHost: 2,
      forms: 0,
      failed: 0,
    });
    expect(r.opened).toEqual([]);
  });
});

describe('T-958 AC 1: nothing here can type, upload, click or submit', () => {
  it('the page the census is given has one call, open', () => {
    // The type has only `open`; a stub built to the type has no other key to give.
    const stub: ReadOnlyPage = { open: () => Promise.resolve(null) };
    expect(Object.keys(stub)).toEqual(['open']);
  });

  it('no census source calls anything that changes a page', () => {
    const banned =
      /\.(fill|type|press|click|dblclick|check|uncheck|setChecked|selectOption|setInputFiles|dispatchEvent|tap|hover|dragTo)\(|\.submit\(|requestSubmit|typeText|setFile/u;
    for (const f of ['census.ts', 'browser.ts', 'cli.ts']) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8')
        .split('\n')
        .filter((l) => !/^\s*(\*|\/\/|\/\*)/u.test(l))
        .join('\n');
      expect(src, f).not.toMatch(banned);
    }
  });
});
