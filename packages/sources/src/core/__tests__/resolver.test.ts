/** URL resolver (T-301, D-11). Pure: these cases never touch the network. */
import { describe, expect, it } from 'vitest';
import { isKnownAtsHost, resolveJobUrl } from '../resolver.js';

const LEVER_ID = '5a3b2c1d-0000-4000-8000-1234567890ab';
const ASHBY_ID = '0f1e2d3c-4b5a-4968-8776-655443322110';

describe('ATS URLs resolve to one canonical posting', () => {
  it.each([
    'https://boards.greenhouse.io/acme/jobs/4012345',
    'https://job-boards.greenhouse.io/acme/jobs/4012345?gh_src=abc&utm_source=x',
    'https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345',
    'https://boards-api.greenhouse.io/v1/boards/acme/jobs/4012345',
    'https://job-boards.eu.greenhouse.io/Acme/jobs/4012345#apply',
  ])('greenhouse: %s', (url) => {
    expect(resolveJobUrl(url)).toEqual({
      kind: 'ats_posting',
      ats: 'greenhouse',
      boardSlug: 'acme',
      externalId: '4012345',
      canonicalUrl: 'https://job-boards.greenhouse.io/acme/jobs/4012345',
      boardUrl: 'https://job-boards.greenhouse.io/acme',
    });
  });

  it.each([
    `https://jobs.lever.co/acme/${LEVER_ID}`,
    `https://jobs.lever.co/Acme/${LEVER_ID.toUpperCase()}/apply?lever-source=LinkedIn`,
    `https://jobs.eu.lever.co/acme/${LEVER_ID}`,
  ])('lever: %s', (url) => {
    expect(resolveJobUrl(url)).toMatchObject({
      kind: 'ats_posting',
      ats: 'lever',
      boardSlug: 'acme',
      externalId: LEVER_ID,
      canonicalUrl: `https://jobs.lever.co/acme/${LEVER_ID}`,
    });
  });

  it.each([
    `https://jobs.ashbyhq.com/Acme/${ASHBY_ID}`,
    `https://jobs.ashbyhq.com/Acme/${ASHBY_ID}/application?utm_source=x`,
  ])('ashby: %s', (url) => {
    expect(resolveJobUrl(url)).toMatchObject({
      kind: 'ats_posting',
      ats: 'ashby',
      boardSlug: 'Acme',
      externalId: ASHBY_ID,
      canonicalUrl: `https://jobs.ashbyhq.com/Acme/${ASHBY_ID}`,
    });
  });
});

describe('aggregators are never fetched', () => {
  it('keeps a LinkedIn job id and the captured hint only', () => {
    expect(
      resolveJobUrl(
        'https://www.linkedin.com/jobs/view/senior-engineer-at-acme-3901234567/?trk=x',
        {
          title: '  Senior   Engineer ',
          company: 'Acme',
        },
      ),
    ).toEqual({
      kind: 'aggregator',
      site: 'linkedin',
      fetch: false,
      externalRef: '3901234567',
      hint: { title: 'Senior Engineer', company: 'Acme' },
    });
  });

  it('reads currentJobId from LinkedIn search URLs', () => {
    expect(
      resolveJobUrl('https://www.linkedin.com/jobs/search/?currentJobId=3901234567&keywords=x'),
    ).toMatchObject({ site: 'linkedin', externalRef: '3901234567' });
  });

  it.each([
    ['https://www.indeed.com/viewjob?jk=abc123def456', 'indeed', 'abc123def456'],
    ['https://uk.indeed.com/jobs?q=x&vjk=0a1b2c3d', 'indeed', '0a1b2c3d'],
    ['https://www.glassdoor.com/job-listing/x.htm?jl=1009876543', 'glassdoor', '1009876543'],
    ['http://www.linkedin.com/jobs/view/123', 'linkedin', '123'],
  ])('%s', (url, site, ref) => {
    expect(resolveJobUrl(url)).toMatchObject({
      kind: 'aggregator',
      site,
      externalRef: ref,
      fetch: false,
    });
  });

  it('follows a nested ATS apply link carried in the URL itself', () => {
    const nested = encodeURIComponent('https://boards.greenhouse.io/acme/jobs/4012345');
    expect(
      resolveJobUrl(`https://www.linkedin.com/jobs/view/externalApply/1?url=${nested}`),
    ).toMatchObject({
      kind: 'aggregator',
      embedded: { ats: 'greenhouse', boardSlug: 'acme', externalId: '4012345' },
    });
  });

  it('ignores a nested link that is not https or not an ATS', () => {
    const r = resolveJobUrl(
      `https://www.linkedin.com/jobs/view/1?url=${encodeURIComponent('http://boards.greenhouse.io/a/jobs/1')}`,
    );
    expect(r).not.toHaveProperty('embedded');
  });
});

describe('company sites and the rest', () => {
  it('turns gh_jid / ashby_jid on a company site into a hint', () => {
    expect(resolveJobUrl('https://acme.com/careers/job?gh_jid=4012345')).toEqual({
      kind: 'ats_hint',
      ats: 'greenhouse',
      externalId: '4012345',
      host: 'acme.com',
    });
    expect(resolveJobUrl(`https://acme.com/careers?ashby_jid=${ASHBY_ID}`)).toMatchObject({
      kind: 'ats_hint',
      ats: 'ashby',
    });
  });

  it('strips query and fragment from unknown pages', () => {
    expect(resolveJobUrl('https://acme.com/careers/eng-1?utm_source=x#top')).toEqual({
      kind: 'unknown',
      url: 'https://acme.com/careers/eng-1',
    });
  });

  it.each([
    ['not a url', 'not_a_url'],
    ['javascript:alert(1)', 'not_a_url'],
    ['http://acme.com/careers', 'not_https'],
  ])('invalid: %s', (url, reason) => {
    expect(resolveJobUrl(url)).toEqual({ kind: 'invalid', reason });
  });

  it.each([
    'https://boards.greenhouse.io/acme/jobs/not-a-number',
    'https://jobs.lever.co/acme/not-a-uuid',
    'https://boards.greenhouse.io/../jobs/1',
  ])('malformed ATS URLs are not postings: %s', (url) => {
    expect(resolveJobUrl(url).kind).not.toBe('ats_posting');
  });

  it('knows the ATS hosts apply URLs may point at (TM-DSC-02)', () => {
    expect(isKnownAtsHost('jobs.lever.co')).toBe(true);
    expect(isKnownAtsHost('JOB-BOARDS.GREENHOUSE.IO')).toBe(true);
    expect(isKnownAtsHost('greenhouse.io.evil.com')).toBe(false);
  });
});
