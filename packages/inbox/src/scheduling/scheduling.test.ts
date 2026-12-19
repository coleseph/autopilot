import { describe, expect, it } from 'vitest';
import { DEADLINE_CASES, labelledCases } from './labelled.js';
import { extractDeadline, extractSchedulingLinks, normalizeSchedulingUrl } from './extract.js';

describe('scheduling links (AC 1)', () => {
  const cases = labelledCases();

  it('extracts at least 95% of the labelled set exactly', () => {
    const wrong = cases.filter(
      (c) =>
        JSON.stringify(extractSchedulingLinks(c.body).map((l) => l.url)) !==
        JSON.stringify(c.expected),
    );
    expect(cases.length).toBeGreaterThanOrEqual(80);
    expect(wrong.map((c) => c.id)).toEqual([]);
    expect((cases.length - wrong.length) / cases.length).toBeGreaterThanOrEqual(0.95);
  });

  it('never accepts a look-alike, http, user-info or custom-port URL', () => {
    for (const u of [
      'https://calendly.com.evil.example/x',
      'http://calendly.com/x',
      'https://calendly.com@evil.example/x',
      'https://calendly.com:444/x',
      'https://evilcalendly.com/x',
    ])
      expect(normalizeSchedulingUrl(u), u).toBeNull();
  });

  it('labels the provider and bounds the list and the scan', () => {
    expect(normalizeSchedulingUrl('https://acme.goodtime.io/schedule/1')?.provider).toBe(
      'goodtime',
    );
    expect(
      normalizeSchedulingUrl('https://app.greenhouse.io/interview_scheduling/1')?.provider,
    ).toBe('greenhouse');
    expect(normalizeSchedulingUrl('https://app.greenhouse.io/jobs/1')).toBeNull();
    const many = Array.from({ length: 20 }, (_, i) => `https://calendly.com/p${String(i)}/x`).join(
      ' ',
    );
    expect(extractSchedulingLinks(many)).toHaveLength(5);
    expect(extractSchedulingLinks(`${'x '.repeat(50_000)} https://calendly.com/late/x`)).toEqual(
      [],
    );
  });
});

describe('deadlines', () => {
  it.each(DEADLINE_CASES.map((c) => [c.id, c] as const))('%s', (_id, c) => {
    expect(extractDeadline(c.body, new Date(c.receivedAt))).toBe(c.expected);
  });
});
