import { describe, expect, it } from 'vitest';
import { checkApplyUrl } from './apply-url.js';
import {
  DUPLICATE_MAX_DISTANCE,
  blockKey,
  companyKey,
  fingerprint,
  locationKey,
  sameJob,
} from './fingerprint.js';
import { ghostScore } from './ghost.js';
import { hamming, simhash, toHex } from './simhash.js';

/** A small seeded generator so the labelled set is reproducible. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SUBJECTS = [
  'backend services',
  'data pipelines',
  'the billing platform',
  'our mobile apps',
  'infrastructure',
  'search relevance',
  'payments',
  'developer tooling',
];
const VERBS = ['design', 'build', 'operate', 'review', 'migrate', 'scale', 'monitor', 'document'];
const SKILLS = [
  'TypeScript',
  'Go',
  'Python',
  'Kubernetes',
  'PostgreSQL',
  'Kafka',
  'React',
  'Terraform',
  'GraphQL',
  'Rust',
];
const PERKS = [
  'health coverage',
  'equity',
  'learning budget',
  'flexible hours',
  'parental leave',
  'home office stipend',
];

/** One synthetic posting body of ~20 sentences, unique per seed. */
function body(seed: number): string {
  const r = rng(seed * 7919 + 13);
  const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)] as T;
  const lines: string[] = [];
  for (let i = 0; i < 20; i += 1) {
    const k = Math.floor(r() * 3);
    if (k === 0)
      lines.push(
        `You will ${pick(VERBS)} ${pick(SUBJECTS)} together with a team of ${2 + Math.floor(r() * 9)} engineers in cycle ${Math.floor(r() * 90)}.`,
      );
    else if (k === 1)
      lines.push(
        `We expect ${1 + Math.floor(r() * 9)} years with ${pick(SKILLS)} and ${pick(SKILLS)} plus experience to ${pick(VERBS)} ${pick(SUBJECTS)}.`,
      );
    else
      lines.push(
        `Benefits include ${pick(PERKS)} and ${pick(PERKS)}, reviewed in round ${Math.floor(r() * 90)}.`,
      );
  }
  return lines.join(' ');
}

const BASE = {
  company: 'Acme Robotics, Inc.',
  normalizedTitle: 'senior backend engineer',
  locations: [{ city: 'Austin', region: 'US-TX', country: 'US', kind: 'onsite' as const }],
};

describe('simhash and fingerprints', () => {
  it('identical text hashes identically; unrelated text is far away', () => {
    expect(simhash(body(1))).toBe(simhash(body(1)));
    expect(hamming(simhash(body(1)), simhash(body(2)))).toBeGreaterThan(DUPLICATE_MAX_DISTANCE);
  });

  it('gives the same value as the version that wrote the stored fingerprints', () => {
    // Values from the BigInt version before T-824: a change here would split every stored group.
    expect(toHex(simhash(''))).toBe('e3b0c44298fc1c14');
    expect(toHex(simhash('one two'))).toBe('8ab63e29a4ba14e4');
    expect(toHex(simhash('Senior Backend Engineer building APIs in Go'))).toBe('fd76aa8a0e685be0');
  });

  it('company, title and location keys ignore case, punctuation and legal suffixes', () => {
    expect(companyKey('Acme Robotics, Inc.')).toBe(companyKey('ACME ROBOTICS LLC'));
    const a = locationKey([
      { city: 'Austin', region: 'US-TX', country: 'US' },
      { city: 'Remote', kind: 'remote', country: 'US' },
    ]);
    const b = locationKey([
      { kind: 'remote', country: 'us' },
      { city: 'austin', region: 'us-tx', country: 'us' },
    ]);
    expect(a).toBe(b); // order and case do not matter
    expect(locationKey([{ city: 'Austin', region: 'US-TX', country: 'US' }])).toBe(
      locationKey([{ city: 'AUSTIN', region: 'us-tx', country: 'us' }]),
    );
    expect(blockKey({ ...BASE, locations: BASE.locations })).toBe(
      blockKey({ ...BASE, company: 'acme robotics', normalizedTitle: 'Senior Backend Engineer' }),
    );
  });

  it('a different location or title is never the same block', () => {
    const other = {
      ...BASE,
      locations: [{ city: 'Denver', region: 'US-CO', country: 'US', kind: 'onsite' as const }],
    };
    expect(blockKey(other)).not.toBe(blockKey(BASE));
    expect(blockKey({ ...BASE, normalizedTitle: 'staff backend engineer' })).not.toBe(
      blockKey(BASE),
    );
  });
});

describe('labelled duplicate set (AC 1: false merges <= 2%)', () => {
  const N = 120;
  it('merges reposts with light edits and almost never merges different postings', () => {
    let truePos = 0;
    for (let i = 0; i < N; i += 1) {
      const original = body(i);
      // A repost: an added line and one word changed.
      const edited = `${original} Apply by end of quarter.`.replace('You will', 'You\u2019ll');
      if (
        sameJob(
          fingerprint({ ...BASE, description: original }).value,
          fingerprint({ ...BASE, description: edited }).value,
        )
      )
        truePos += 1;
    }
    // Hard negatives: SAME company, title and location, genuinely different descriptions.
    let falseMerges = 0;
    for (let i = 0; i < N; i += 1) {
      const a = fingerprint({ ...BASE, description: body(i) }).value;
      const b = fingerprint({ ...BASE, description: body(i + 1000) }).value;
      if (sameJob(a, b)) falseMerges += 1;
    }
    expect(falseMerges / N).toBeLessThanOrEqual(0.02);
    expect(truePos / N).toBeGreaterThanOrEqual(0.9);
  });

  it('postings for different places never merge even with identical text', () => {
    const d = body(5);
    const a = fingerprint({ ...BASE, description: d }).value;
    const b = fingerprint({
      ...BASE,
      locations: [{ city: 'Denver', region: 'US-CO', country: 'US' }],
      description: d,
    }).value;
    expect(sameJob(a, b)).toBe(false);
  });
});

describe('apply URL trust (TM-DSC-02)', () => {
  it.each([
    ['https://boards.greenhouse.io/acme/jobs/1', null, true],
    ['https://jobs.lever.co/acme/abc', null, true],
    ['https://jobs.ashbyhq.com/acme/abc', null, true],
    ['https://careers.acme.com/apply/1', 'acme.com', true],
    ['https://evilgreenhouse.io/acme/jobs/1', null, false],
    ['https://greenhouse.io.evil.test/x', null, false],
    ['http://boards.greenhouse.io/acme/jobs/1', null, false],
    ['https://user:pw@boards.greenhouse.io/x', null, false],
    ['https://boards.greenhouse.io:8443/x', null, false],
    ['https://203.0.113.9/apply', null, false],
    ['not a url', null, false],
    ['https://acme.com.attacker.test/apply', 'acme.com', false],
  ])('%s -> %s', (url, domain, trusted) => {
    expect(checkApplyUrl(url, domain).trusted).toBe(trusted);
  });
});

describe('ghost score', () => {
  const now = new Date('2026-12-19T00:00:00Z');
  const base = {
    now,
    postedAt: new Date('2026-12-10T00:00:00Z'),
    firstSeenAt: null,
    repostCount: 0,
    descriptionLength: 2000,
    applyUrlTrusted: true,
    reportCount: 0,
  };
  it('a fresh posting on a trusted host looks live', () => {
    expect(ghostScore(base)).toEqual({ score: 0, reasons: [] });
  });
  it('age and reposts raise the score with named reasons', () => {
    const r = ghostScore({ ...base, postedAt: new Date('2026-05-01T00:00:00Z'), repostCount: 2 });
    expect(r.reasons).toEqual(['age_180d', 'reposted_often']);
    expect(r.score).toBe(0.75);
  });
  it('an untrusted apply link is at least 0.8 and flagged', () => {
    const r = ghostScore({ ...base, applyUrlTrusted: false });
    expect(r.score).toBeGreaterThanOrEqual(0.8);
    expect(r.reasons).toContain('untrusted_apply_url');
  });
  it('is capped at 1 and falls back to first-seen when there is no posted date', () => {
    const r = ghostScore({
      ...base,
      postedAt: null,
      firstSeenAt: new Date('2025-01-01T00:00:00Z'),
      repostCount: 5,
      reportCount: 9,
      applyUrlTrusted: false,
      descriptionLength: 10,
    });
    expect(r.score).toBe(1);
  });
});
