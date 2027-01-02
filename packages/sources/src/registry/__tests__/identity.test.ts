import { describe, expect, it } from 'vitest';
import {
  boardSourceKey,
  boardUrlOf,
  MAX_SOURCE_URL,
  sourceKeyOf,
  sourceOf,
  SOURCE_SYSTEMS,
} from '../identity.js';

/** Every address form of docs/design/T-971.md D1, with the key it must give. */
const FORMS: readonly (readonly [string, string])[] = [
  ['https://boards.greenhouse.io/acme', 'ats:greenhouse:acme'],
  ['https://job-boards.greenhouse.io/Acme', 'ats:greenhouse:acme'],
  ['https://job-boards.greenhouse.io/acme/', 'ats:greenhouse:acme'],
  ['https://boards-api.greenhouse.io/v1/boards/acme/jobs', 'ats:greenhouse:acme'],
  ['https://boards-api.greenhouse.io/v1/boards/ACME/jobs?content=true', 'ats:greenhouse:acme'],
  ['https://boards.greenhouse.io/embed/job_board?for=acme', 'ats:greenhouse:acme'],
  ['https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345', 'ats:greenhouse:acme'],
  ['https://job-boards.greenhouse.io/acme/jobs/4012345', 'ats:greenhouse:acme'],
  ['https://boards.greenhouse.io/acme/jobs/4012345?gh_src=abc#app', 'ats:greenhouse:acme'],
  ['https://jobs.lever.co/acme', 'ats:lever:acme'],
  ['https://jobs.lever.co/Acme/0f0a1b2c-1111-4222-8333-444455556666', 'ats:lever:acme'],
  ['https://jobs.lever.co/acme/0f0a1b2c-1111-4222-8333-444455556666/apply', 'ats:lever:acme'],
  ['https://api.lever.co/v0/postings/acme', 'ats:lever:acme'],
  ['https://jobs.eu.lever.co/Acme', 'ats:lever:eu:acme'],
  ['https://api.eu.lever.co/v0/postings/acme?mode=json', 'ats:lever:eu:acme'],
  ['https://api.lever.co/v0/postings/acme?mode=json', 'ats:lever:acme'],
  ['https://jobs.ashbyhq.com/Acme', 'ats:ashby:Acme'],
  ['https://jobs.ashbyhq.com/acme', 'ats:ashby:acme'],
  ['https://jobs.ashbyhq.com/Acme/0f0a1b2c-1111-4222-8333-444455556666', 'ats:ashby:Acme'],
  ['https://api.ashbyhq.com/posting-api/job-board/Acme', 'ats:ashby:Acme'],
  ['https://jobs.smartrecruiters.com/Acme', 'ats:smartrecruiters:acme'],
  ['https://jobs.smartrecruiters.com/Acme/743999912345678-engineer', 'ats:smartrecruiters:acme'],
  ['https://careers.smartrecruiters.com/acme', 'ats:smartrecruiters:acme'],
  ['https://api.smartrecruiters.com/v1/companies/acme/postings', 'ats:smartrecruiters:acme'],
  ['https://apply.workable.com/acme', 'ats:workable:acme'],
  ['https://apply.workable.com/acme/j/1A2B3C4D5E/', 'ats:workable:acme'],
  ['https://apply.workable.com/api/v3/accounts/acme/jobs', 'ats:workable:acme'],
  ['https://apply.workable.com/api/v1/widget/accounts/acme?details=true', 'ats:workable:acme'],
  ['https://acme.recruitee.com', 'ats:recruitee:acme'],
  ['https://ACME.recruitee.com/o/senior-engineer', 'ats:recruitee:acme'],
  ['https://acme.recruitee.com/api/offers/', 'ats:recruitee:acme'],
  ['https://acme.teamtailor.com', 'ats:teamtailor:acme'],
  ['https://ACME.teamtailor.com/jobs/8909399-backend-engineer', 'ats:teamtailor:acme'],
  ['https://acme.teamtailor.com/jobs.rss?per_page=50', 'ats:teamtailor:acme'],
  ['https://www.acme.com/careers', 'site:acme.com'],
  ['https://acme.com/jobs/openings?team=eng', 'site:acme.com'],
  ['https://ACME.com:443/', 'site:acme.com'],
  ['https://careers.acme.com/', 'site:careers.acme.com'],
];

/** Addresses that are not a source: no key, so nothing more happens to them. */
const NOT_SOURCES: readonly (readonly [string, string])[] = [
  ['LinkedIn', 'https://www.linkedin.com/jobs/view/3912345678'],
  ['LinkedIn company page', 'https://www.linkedin.com/company/acme/jobs/'],
  ['Indeed', 'https://www.indeed.com/viewjob?jk=abc123'],
  ['Indeed, another country', 'https://de.indeed.com/cmp/acme/jobs'],
  ['Glassdoor', 'https://www.glassdoor.com/job-listing/x?jl=1'],
  [
    'a LinkedIn link that carries a board',
    'https://www.linkedin.com/redir?url=https%3A%2F%2Fjobs.lever.co%2Facme',
  ],
  ['a feed we read by its own reader', 'https://www.themuse.com/jobs/acme/engineer'],
  ['a job board', 'https://www.ziprecruiter.com/c/Acme/Jobs'],
  ['a job board with country sites', 'https://www.adzuna.co.uk/jobs/details/1'],
  ['plain http', 'http://jobs.lever.co/acme'],
  ['an IPv4 address', 'https://93.184.216.34/careers'],
  ['an IPv6 address', 'https://[2001:db8::1]/careers'],
  ['a private name', 'https://jobs.internal/careers'],
  ['localhost', 'https://localhost/careers'],
  ['another port', 'https://jobs.lever.co:8443/acme'],
  ['credentials', 'https://user:pw@jobs.lever.co/acme'],
  ['a file address', 'file:///etc/passwd'],
  ['a script address', 'javascript:alert(1)'],
  ['a name in another script', 'https://jobs.l\u0435ver.co/acme'],
  ['a punycode name', 'https://xn--jobs-lver-9fg.co/acme'],
  ['not an address', 'acme'],
  ['the robots file of a hiring-system host', 'https://boards.greenhouse.io/robots.txt'],
  ['the sitemap of a hiring-system host', 'https://jobs.lever.co/sitemap.xml'],
  ['a hiring-system host with no board', 'https://job-boards.greenhouse.io/'],
  ['a hiring-system home page', 'https://www.greenhouse.io/careers'],
  ["Teamtailor's own careers host", 'https://career.teamtailor.com/jobs'],
  [
    'a Teamtailor host in a region, which the reader does not ask',
    'https://acme.na.teamtailor.com/jobs',
  ],
  ['an API address that names no board', 'https://boards-api.greenhouse.io/v1/'],
  ['an embed with no board', 'https://boards.greenhouse.io/embed/job_board'],
  ['a slug that is not one', 'https://jobs.lever.co/acme%20inc'],
  ['Recruitee itself', 'https://www.recruitee.com/pricing'],
  ['a Recruitee host two levels down', 'https://a.b.recruitee.com/'],
  ['a Workable API address with no account', 'https://apply.workable.com/api/v3/jobs'],
  ['a bare public suffix', 'https://co.uk/careers'],
  ['an address longer than the limit', `https://jobs.lever.co/acme?x=${'a'.repeat(3000)}`],
];

describe('the identity of a source (T-971 AC 1)', () => {
  it.each(FORMS)('%s has the key %s', (url, key) => {
    expect(sourceKeyOf(url)).toBe(key);
  });

  it.each(NOT_SOURCES)('%s is not a source', (_what, url) => {
    expect(sourceKeyOf(url)).toBeNull();
  });

  it('gives one key for every address form of a board', () => {
    const byKey = new Map<string, number>();
    for (const [, key] of FORMS) byKey.set(key, (byKey.get(key) ?? 0) + 1);
    expect(byKey.get('ats:greenhouse:acme')).toBe(9);
    // Two Ashby slugs that differ only in case are two boards.
    expect(sourceKeyOf('https://jobs.ashbyhq.com/Acme')).not.toBe(
      sourceKeyOf('https://jobs.ashbyhq.com/acme'),
    );
  });

  it('covers every hiring system, and a key read from its own address is the same key', () => {
    const seen = new Set<string>();
    for (const [url] of FORMS) {
      const source = sourceOf(url);
      expect(source, url).not.toBeNull();
      if (source === null) continue;
      expect(sourceOf(source.url)?.key, source.url).toBe(source.key);
      if (source.kind === 'ats') {
        seen.add(source.ats);
        expect(source.url).toBe(boardUrlOf(source.ats, source.slug, source.region));
        // The registry row of the board has the same key as any address of it.
        expect(boardSourceKey({ ats: source.ats, slug: source.slug, url: source.url })).toBe(
          source.key,
        );
      } else {
        expect(boardSourceKey({ ats: 'jsonld', slug: `www.${source.host}`, url })).toBe(source.key);
      }
    }
    expect([...seen].sort()).toEqual([...SOURCE_SYSTEMS].sort());
  });

  it('refuses an address at the length limit plus one and reads one at the limit', () => {
    const base = 'https://jobs.lever.co/acme?x=';
    expect(sourceKeyOf(base + 'a'.repeat(MAX_SOURCE_URL - base.length))).toBe('ats:lever:acme');
    expect(sourceKeyOf(base + 'a'.repeat(MAX_SOURCE_URL - base.length + 1))).toBeNull();
  });
});

describe('the key of a registry row', () => {
  it.each([
    [{ ats: 'greenhouse', slug: 'Acme' }, 'ats:greenhouse:acme'],
    [{ ats: 'ashby', slug: 'Acme' }, 'ats:ashby:Acme'],
    [{ ats: 'recruitee', slug: 'acme', url: 'https://other.example/' }, 'ats:recruitee:acme'],
    [
      { ats: 'jsonld', slug: 'www.acme.com', url: 'https://WWW.Acme.com/careers?x=1' },
      'site:acme.com',
    ],
    [
      { ats: 'jsonld', slug: 'www.acme.com', url: 'https://u:p@careers.acme.com:443/x' },
      'site:careers.acme.com',
    ],
    [{ ats: 'jsonld', slug: 'WWW.Acme.com', url: null }, 'site:acme.com'],
    [{ ats: 'hn_whos_hiring', slug: 'Latest' }, 'feed:hn_whos_hiring:Latest'],
  ])('%j is %s', (board, key) => {
    expect(boardSourceKey(board)).toBe(key);
  });
});
