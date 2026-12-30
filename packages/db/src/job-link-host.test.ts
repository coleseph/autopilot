import { describe, expect, it } from 'vitest';
import { linkOnSourceHost } from './job-link-host.js';

const gh = { ats: 'greenhouse', url: null };

describe('linkOnSourceHost (T-961 D10)', () => {
  it('keeps https links on the source domain, subdomains included', () => {
    expect(linkOnSourceHost('https://job-boards.eu.greenhouse.io/a/jobs/1', gh)).not.toBeNull();
    expect(
      linkOnSourceHost('https://jobs.lever.co/a/1', { ats: 'lever', url: null }),
    ).not.toBeNull();
  });
  it('drops other hosts, lookalikes, http and junk', () => {
    for (const u of [
      'https://evil.example/x',
      'https://greenhouse.io.evil.example/x',
      'https://notgreenhouse.io/x',
      'http://boards.greenhouse.io/x',
      'javascript:alert(1)',
      'not a url',
    ])
      expect(linkOnSourceHost(u, gh), u).toBeNull();
    expect(linkOnSourceHost(null, gh)).toBeNull();
  });
  it('a company-site board allows its own host only', () => {
    const b = { ats: 'custom', url: 'https://careers.acme.example/jobs' };
    expect(linkOnSourceHost('https://careers.acme.example/jobs/9', b)).not.toBeNull();
    expect(linkOnSourceHost('https://other.example/jobs/9', b)).toBeNull();
    expect(linkOnSourceHost('https://x.example/', { ats: 'custom', url: null })).toBeNull();
  });
});
