import { ashby, greenhouse, lever } from '@autopilot/ats-adapters';
import { describe, expect, it } from 'vitest';
import { checkApplyUrl } from './ready';

const prod = { adapters: [greenhouse, lever, ashby], allowFixtureHosts: false };
const local = { ...prod, allowFixtureHosts: true };
const none = { applyUrl: null, ats: null };

describe('ready list apply URL check (T-732 review condition 3)', () => {
  it('returns the adapter’s canonical URL for a supported posting', () => {
    expect(checkApplyUrl('https://boards.greenhouse.io/acme/jobs/123#top', prod)).toEqual({
      applyUrl: 'https://boards.greenhouse.io/acme/jobs/123',
      ats: 'greenhouse',
    });
  });

  it.each([
    ['no URL', null],
    ['not a URL', 'not a url'],
    ['plain http', 'http://boards.greenhouse.io/acme/jobs/123'],
    ['an unknown host', 'https://evil.example/acme/jobs/123'],
    ['a look-alike host', 'https://boards.greenhouse.io.evil.example/acme/jobs/123'],
    ['credentials in the URL', 'https://u:p@boards.greenhouse.io/acme/jobs/123'],
    ['a javascript URL', 'javascript:alert(1)'],
    ['an overlong URL', `https://boards.greenhouse.io/acme/jobs/1?x=${'a'.repeat(2100)}`],
    ['a fixture host outside local', 'http://127.0.0.1:4010/greenhouse/acme/jobs/1'],
  ])('returns no link for %s', (_name, raw) => {
    expect(checkApplyUrl(raw, prod)).toEqual(none);
  });

  it('accepts the loopback fixture only when fixture hosts are allowed', () => {
    expect(checkApplyUrl('http://127.0.0.1:4010/greenhouse/acme/jobs/1', local)).toMatchObject({
      ats: 'greenhouse',
    });
  });

  it('denies everything without adapters (the default)', () => {
    expect(
      checkApplyUrl('https://boards.greenhouse.io/acme/jobs/123', {
        adapters: [],
        allowFixtureHosts: false,
      }),
    ).toEqual(none);
  });
});
