/**
 * Host classification for the real-employer guard (T-008).
 *
 * Fixture hosts are loopback only: the T-007 fake ATS servers bind 127.0.0.1
 * and reject foreign Host headers. Nothing on loopback can be a real employer.
 */

export const FIXTURE_HOSTS: ReadonlySet<string> = new Set([
  '127.0.0.1',
  'localhost',
  '[::1]',
  '::1',
]);

/**
 * Domains that host real employers' application forms or submit endpoints.
 * Matched on the registrable suffix, so subdomains are covered
 * (boards.greenhouse.io, job-boards.greenhouse.io, jobs.lever.co, ...).
 */
export const REAL_EMPLOYER_DOMAINS: readonly string[] = [
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'smartrecruiters.com',
  'recruitee.com',
  'workable.com',
  'myworkdayjobs.com',
  'workday.com',
  'icims.com',
  'jobvite.com',
  'bamboohr.com',
  'linkedin.com',
  'indeed.com',
  'glassdoor.com',
];

function hostOf(target: URL | string): string | null {
  try {
    const url = typeof target === 'string' ? new URL(target) : target;
    return url.hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return null;
  }
}

export function isFixtureHost(target: URL | string): boolean {
  const host = hostOf(target);
  return host !== null && FIXTURE_HOSTS.has(host);
}

export function matchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

export function isKnownEmployerHost(target: URL | string): boolean {
  const host = hostOf(target);
  return host !== null && REAL_EMPLOYER_DOMAINS.some((d) => matchesDomain(host, d));
}

/** Normalized host, or null when the URL does not parse. */
export function normalizedHost(target: URL | string): string | null {
  return hostOf(target);
}
