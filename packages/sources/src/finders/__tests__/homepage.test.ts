import { describe, expect, it } from 'vitest';
import { RobotsCache } from '../../core/robots.js';
import { anchors } from '../../registry/html.js';
import { careersLink, scanHomepage } from '../homepage.js';
import { proposalOfFeedAddress, proposalOfSubmission } from '../posting-link.js';
import { fakeFetcher, fixture, type Canned } from './testing.js';

const HOME = fixture('home.html');
const CAREERS = fixture('careers.html');

function site(pages: Record<string, Canned>) {
  const fake = fakeFetcher((url) => pages[url]);
  return {
    ...fake,
    deps: { fetcher: fake.fetcher, robots: new RobotsCache(fake.fetcher, 'AutopilotBot') },
  };
}

const ACME = {
  'https://acme-robotics.com/robots.txt': {
    body: 'User-agent: *\nDisallow: /admin\n',
    type: 'text/plain',
  },
  'https://acme-robotics.com/': { body: HOME },
  'https://acme-robotics.com/company/careers': { body: CAREERS },
};

describe('the homepage finder (T-971 D3)', () => {
  it('reads robots.txt, the homepage and one careers link, and proposes what they name', async () => {
    const { deps, log } = site(ACME);
    const found = await scanHomepage(deps, 'acme-robotics.com');
    expect(log).toEqual([
      'https://acme-robotics.com/robots.txt',
      'https://acme-robotics.com/',
      'https://acme-robotics.com/company/careers',
    ]);
    expect(found.map((p) => [p.source.key, p.evidenceUrl, p.companyHint])).toEqual([
      ['ats:lever:acmerobotics', 'https://acme-robotics.com/', 'acme-robotics.com'],
      [
        'ats:workable:acme-robotics',
        'https://acme-robotics.com/company/careers',
        'acme-robotics.com',
      ],
      ['site:acme-robotics.com', 'https://acme-robotics.com/company/careers', 'acme-robotics.com'],
    ]);
  });

  it('picks the first careers link on the same host and never one on another site', () => {
    expect(careersLink(anchors(HOME), 'https://acme-robotics.com/')).toBe(
      'https://acme-robotics.com/company/careers',
    );
    const other = anchors(
      '<a href="https://careers.other.example/jobs">Careers</a><a href="http://acme.com/jobs">Jobs</a>',
    );
    expect(careersLink(other, 'https://acme.com/')).toBeUndefined();
    const german = anchors('<a href="/ueber-uns">Über uns</a><a href="/de/karriere/">Karriere</a>');
    expect(careersLink(german, 'https://acme.de/')).toBe('https://acme.de/de/karriere/');
    const byText = anchors('<a href="/x1"><b>Trabaja con   nosotros</b></a>');
    expect(careersLink(byText, 'https://acme.es/')).toBe('https://acme.es/x1');
  });

  it('obeys robots.txt for the homepage itself', async () => {
    const { deps, log } = site({
      ...ACME,
      'https://acme-robotics.com/robots.txt': {
        body: 'User-agent: *\nDisallow: /\n',
        type: 'text/plain',
      },
    });
    expect(await scanHomepage(deps, 'acme-robotics.com')).toEqual([]);
    expect(log).toEqual(['https://acme-robotics.com/robots.txt']);
  });

  it('skips a careers page robots.txt disallows, keeping what the homepage named', async () => {
    const { deps, log } = site({
      ...ACME,
      'https://acme-robotics.com/robots.txt': {
        body: 'User-agent: *\nDisallow: /company/\n',
        type: 'text/plain',
      },
    });
    const found = await scanHomepage(deps, 'acme-robotics.com');
    expect(found.map((p) => p.source.key)).toEqual(['ats:lever:acmerobotics']);
    expect(log).toHaveLength(2);
  });

  it('reads nothing further when the homepage redirects to another site', async () => {
    const { deps, log } = site({
      ...ACME,
      'https://acme-robotics.com/': { body: HOME, finalUrl: 'https://parked-domains.example/' },
    });
    expect(await scanHomepage(deps, 'acme-robotics.com')).toEqual([]);
    expect(log).toHaveLength(2);
  });

  it('asks the robots.txt of the host the homepage redirects to, and obeys it', async () => {
    const moved = {
      ...ACME,
      'https://acme-robotics.com/': { body: HOME, finalUrl: 'https://www.acme-robotics.com/' },
    };
    const closed = site({
      ...moved,
      'https://www.acme-robotics.com/robots.txt': {
        body: 'User-agent: *\nDisallow: /\n',
        type: 'text/plain',
      },
    });
    expect(await scanHomepage(closed.deps, 'acme-robotics.com')).toEqual([]);
    expect(closed.log).toEqual([
      'https://acme-robotics.com/robots.txt',
      'https://acme-robotics.com/',
      'https://www.acme-robotics.com/robots.txt',
    ]);
    const open = site({
      ...moved,
      'https://www.acme-robotics.com/robots.txt': { body: '', type: 'text/plain' },
    });
    const found = await scanHomepage(open.deps, 'acme-robotics.com');
    expect(found.map((p) => p.source.key)).toContain('ats:lever:acmerobotics');
  });

  it('makes no request at all for a domain that is not a source (D7)', async () => {
    const hostile = [
      '93.184.216.34',
      '[::1]',
      'localhost',
      'intranet.corp',
      'user:pw@acme.com',
      'acme.com:8443',
      'acme.com/../../etc',
      'www.linkedin.com',
      'boards.greenhouse.io',
      'www.indeed.com',
      'a'.repeat(3000) + '.com',
      'ac\u043Ce.com',
      '',
    ];
    const { deps, log } = site(ACME);
    for (const domain of hostile) expect(await scanHomepage(deps, domain), domain).toEqual([]);
    expect(log).toEqual([]);
  });

  it('a page that is not HTML, or an error page, proposes nothing', async () => {
    const pdf = site({
      ...ACME,
      'https://acme-robotics.com/': { body: '%PDF', type: 'application/pdf' },
    });
    expect(await scanHomepage(pdf.deps, 'acme-robotics.com')).toEqual([]);
    const gone = site({ ...ACME, 'https://acme-robotics.com/': { status: 500, body: HOME } });
    expect(await scanHomepage(gone.deps, 'acme-robotics.com')).toEqual([]);
  });
});

describe('the posting-link finder (T-971 D3)', () => {
  it('a feed posting proposes the board its address names, and only a board', () => {
    expect(
      proposalOfFeedAddress(
        'https://jobs.lever.co/Acme/0f0a1b2c-1111-4222-8333-444455556666/apply',
      ),
    ).toEqual({
      source: {
        kind: 'ats',
        key: 'ats:lever:acme',
        ats: 'lever',
        slug: 'acme',
        url: 'https://jobs.lever.co/acme',
      },
      evidenceUrl: 'https://jobs.lever.co/acme',
      companyHint: 'acme',
    });
    expect(proposalOfFeedAddress('https://www.themuse.com/jobs/acme/engineer')).toBeUndefined();
    expect(proposalOfFeedAddress('https://www.acme.com/careers/1')).toBeUndefined();
    expect(proposalOfFeedAddress('https://www.linkedin.com/jobs/view/1')).toBeUndefined();
  });

  it('a submission keeps only the key: no query, token, credentials or path a person typed (condition 1)', () => {
    const typed = 'https://www.acme.com/careers/open?token=SECRET-123&email=me%40example.com#frag';
    const p = proposalOfSubmission(typed);
    expect(p).toEqual({
      source: { kind: 'site', key: 'site:acme.com', host: 'acme.com', url: 'https://acme.com/' },
      evidenceUrl: 'https://acme.com/',
      foundByUser: true,
    });
    expect(JSON.stringify(p)).not.toMatch(/SECRET|token|email|careers/);
    // Credentials in an address are refused outright, so nothing of it is kept.
    expect(proposalOfSubmission('https://me:hunter2@www.acme.com/careers')).toBeUndefined();
    expect(proposalOfSubmission('https://www.glassdoor.com/Jobs/acme')).toBeUndefined();
  });
});
