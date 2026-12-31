import { describe, expect, it } from 'vitest';
import { DEADLINE_CASES, labelledCases } from './labelled.js';
import { extractDeadline, extractSchedulingLinks, normalizeSchedulingUrl } from './extract.js';
import { interviewFacts } from './facts.js';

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

describe('deadlines count from the day it arrived where the person is (T-847 AC 2)', () => {
  // 03:00 UTC on 14 December is 19:00 on 13 December in Los Angeles.
  const at = new Date('2026-12-14T03:00:00Z');
  it.each([
    ['within 2 days', 'America/Los_Angeles', '2026-12-15'],
    ['within 2 days', null, '2026-12-16'],
    ['by Monday', 'America/Los_Angeles', '2026-12-14'],
    ['by Monday', null, '2026-12-21'],
    ['by Friday', 'America/Los_Angeles', '2026-12-18'],
    ['by December 11', 'America/Los_Angeles', '2027-12-11'],
    ['by December 18', 'America/Los_Angeles', '2026-12-18'],
    ['within 2 days', 'Mars/Olympus', '2026-12-16'],
  ])('%s in %s is %s', (body, zone, expected) => {
    expect(extractDeadline(`Please reply ${body}.`, at, zone)).toBe(expected);
  });
});

describe('interviewFacts', () => {
  const text =
    'Pick a time: https://calendly.com/a/30min?utm_source=x. Please reply by December 18.';
  const at = new Date('2026-12-14T10:00:00Z');
  it('keeps the link and date for an authenticated sender', () => {
    expect(interviewFacts(text, true, at)).toEqual({
      schedulingUrl: 'https://calendly.com/a/30min',
      provider: 'calendly',
      senderVerified: true,
      replyBy: new Date('2026-12-18T23:59:59Z'),
    });
  });
  it("ends the reply-by day in the person's zone, not at midnight UTC (T-847 AC 2)", () => {
    expect(interviewFacts(text, true, at, 'America/Los_Angeles').replyBy).toEqual(
      new Date('2026-12-19T07:59:59Z'),
    );
  });
  it('drops the link for an unauthenticated sender but keeps the date', () => {
    const f = interviewFacts(text, false, at);
    expect(f.schedulingUrl).toBeNull();
    expect(f.provider).toBeNull();
    expect(f.senderVerified).toBe(false);
    expect(f.replyBy).not.toBeNull();
  });
});
