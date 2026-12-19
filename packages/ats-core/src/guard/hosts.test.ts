import { describe, expect, it } from 'vitest';
import { isFixtureHost, isKnownEmployerHost, normalizedHost } from './hosts.js';

describe('hosts', () => {
  it.each(['http://127.0.0.1:4100/x', 'http://localhost:3000', 'http://[::1]:8080/'])(
    '%s is a fixture',
    (u) => {
      expect(isFixtureHost(u)).toBe(true);
    },
  );

  it.each([
    'https://boards.greenhouse.io/acme/jobs/1',
    'https://127.0.0.1.nip.io/',
    'https://localhost.example.com/',
    'https://evil.com/?h=127.0.0.1',
    'not a url',
  ])('%s is not a fixture', (u) => {
    expect(isFixtureHost(u)).toBe(false);
  });

  it.each([
    'https://boards.greenhouse.io/acme/jobs/1',
    'https://job-boards.greenhouse.io/acme',
    'https://jobs.lever.co/acme/1/apply',
    'https://jobs.ashbyhq.com/acme',
    'https://BOARDS.GREENHOUSE.IO./x',
    'https://acme.wd5.myworkdayjobs.com/x',
  ])('%s is a known employer host', (u) => {
    expect(isKnownEmployerHost(u)).toBe(true);
  });

  it.each(['https://notgreenhouse.io/', 'https://greenhouse.io.evil.com/', 'http://127.0.0.1/'])(
    '%s is not a known employer host',
    (u) => {
      expect(isKnownEmployerHost(u)).toBe(false);
    },
  );

  it('normalizes case and trailing dots', () => {
    expect(normalizedHost('https://Jobs.Lever.Co./a')).toBe('jobs.lever.co');
    expect(normalizedHost('::::')).toBeNull();
  });
});
