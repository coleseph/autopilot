import { parseLocation, type PreferredLocation } from '../../preferences/location.js';
import type { JobFacts, JobPlace, SeekerFacts } from '../types.js';

export const NOW = new Date('2026-12-19T12:00:00Z');
export const daysAgo = (d: number): Date => new Date(NOW.getTime() - d * 86_400_000);

export function area(text: string, radiusMiles = 30): PreferredLocation {
  const p = parseLocation(text);
  if (!p) throw new Error(`unknown place ${text}`);
  return { ...p, radiusMiles };
}

export const SEATTLE: JobPlace = {
  kind: 'hybrid',
  city: 'Seattle',
  region: 'US-WA',
  country: 'US',
  lat: 47.6062,
  lon: -122.3321,
};
export const BELLEVUE: JobPlace = { ...SEATTLE, city: 'Bellevue', lat: 47.6101, lon: -122.2015 };
export const AUSTIN: JobPlace = {
  kind: 'onsite',
  city: 'Austin',
  region: 'US-TX',
  country: 'US',
  lat: 30.2672,
  lon: -97.7431,
};
export const REMOTE_US: JobPlace = {
  kind: 'remote',
  city: null,
  region: null,
  country: 'US',
  lat: null,
  lon: null,
};

/** A senior backend engineer in Seattle open to remote or hybrid. */
export function seeker(over: Partial<SeekerFacts> = {}): SeekerFacts {
  return {
    profileId: 'p1',
    titles: [{ titleId: 't-backend', seniority: 'senior' }],
    compFloor: 150_000,
    compTarget: 190_000,
    compCurrency: 'USD',
    locations: [area('Seattle, WA')],
    workModes: ['remote', 'hybrid'],
    workTypes: [],
    relocationOk: false,
    excludedCompanyIds: [],
    eligibility: { sponsorshipRequired: false, usPerson: true, clearance: 'none' },
    skills: ['Python', 'Go', 'PostgreSQL', 'Kubernetes', 'AWS', 'Docker', 'gRPC'],
    yearsExperience: 7,
    ...over,
  };
}

const req = (
  text: string,
  required = true,
  kind: 'skill' | 'experience' = 'skill',
  years: number | null = null,
) => ({
  kind,
  text,
  required,
  years,
});

/** A well-matched senior backend posting, remote, fresh, paying at target. */
export function job(over: Partial<JobFacts> = {}): JobFacts {
  return {
    jobId: 'j1',
    companyId: 'c1',
    titleId: 't-backend',
    seniority: 'senior',
    remoteType: 'remote',
    employmentType: null,
    locations: [REMOTE_US],
    compMin: 170_000,
    compMax: 210_000,
    compCurrency: 'USD',
    postedAt: daysAgo(2),
    firstSeenAt: daysAgo(2),
    closedAt: null,
    ghostScore: 0,
    requirements: [
      req('5+ years building backend services', true, 'experience', 5),
      req('Strong Python or Go'),
      req('PostgreSQL'),
      req('Kubernetes in production'),
      req('Experience with Kafka', false),
    ],
    knockouts: [],
    ...over,
  };
}

export { req };
