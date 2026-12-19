import { describe, expect, it } from 'vitest';
import { locateQuote, looseView, spanMatchesQuote } from './locate.js';
import { checkResumeName, findResumeName } from './name-check.js';
import {
  experienceMatchKey,
  normalizeFactText,
  normalizeLoose,
  normalizeResumeText,
} from './normalize.js';

describe('normalizeResumeText', () => {
  it('NFKC, invisible and control characters, bullets, spaces, newlines', () => {
    const raw =
      'Ｊａｎｅ\u200B Doe\r\n\r\n\r\n\r\n\r\n•\tLed   migration\u00A0to AWS\n▪ Cut costs\n* Wrote docs\n– Hired 3\n-5% churn\n\u0007Bell';
    expect(normalizeResumeText(raw)).toBe(
      'Jane Doe\n\n\n- Led migration to AWS\n- Cut costs\n- Wrote docs\n- Hired 3\n-5% churn\nBell',
    );
  });

  it('is idempotent', () => {
    const once = normalizeResumeText(' • a\t\tb \n\n\n\n\nc ');
    expect(normalizeResumeText(once)).toBe(once);
  });

  it('loose and fact forms ignore case, quotes, dashes, bullets and trailing punctuation', () => {
    expect(normalizeLoose('  Led “Project”\u2014Fast  ')).toBe('led "project"-fast');
    expect(normalizeFactText('- Shipped the API.')).toBe('shipped the api');
    expect(experienceMatchKey('Acme, Inc.', 'Sr. Engineer')).toBe('acme inc|sr engineer');
    expect(experienceMatchKey(null, 'Engineer')).toBe('|engineer');
  });
});

describe('locateQuote (AC 1)', () => {
  const text = 'Acme Corp\n- Led the move to AWS\n- Led the move to AWS\n- Cut  p95 latency by 40%';

  it('finds exact quotes and prefers the first match at or after the cursor', () => {
    const first = locateQuote(text, 'Led the move to AWS');
    expect(first).toEqual([12, 31]);
    const second = locateQuote(text, 'Led the move to AWS', first?.[1] ?? 0);
    expect(second?.[0]).toBeGreaterThan(first?.[1] ?? 0);
  });

  it('falls back to a loose match (case, whitespace, dashes) and maps back to the source', () => {
    const span = locateQuote(text, 'cut p95 LATENCY by 40%');
    expect(span).not.toBeNull();
    expect(text.slice(span?.[0], span?.[1])).toBe('Cut  p95 latency by 40%');
    expect(spanMatchesQuote(text, span ?? [0, 0], 'cut p95 LATENCY by 40%')).toBe(true);
  });

  it('returns null for invented or too-short quotes', () => {
    expect(locateQuote(text, 'Grew revenue by 40%')).toBeNull();
    expect(locateQuote(text, 'Le')).toBeNull();
  });

  it('property: any substring of the text is located and round-trips loosely', () => {
    const body = normalizeResumeText(
      'Jane Q. Example\nSenior Engineer — Initech\n• Built “billing” v2 in TypeScript\n• Cut costs 30%\tquarter-over-quarter\nPython, Go, SQL',
    );
    const view = looseView(body);
    let seed = 7;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let i = 0; i < 500; i += 1) {
      const start = rand(body.length - 4);
      const end = start + 3 + rand(Math.min(40, body.length - start - 3));
      const quote = body.slice(start, end);
      if (quote.trim().length < 3) continue;
      const mangled = rand(2) === 0 ? quote.toUpperCase() : quote.replace(/ /gu, '   ');
      const span = locateQuote(body, mangled, 0, view);
      expect(span, JSON.stringify(mangled)).not.toBeNull();
      expect(spanMatchesQuote(body, span ?? [0, 0], mangled)).toBe(true);
    }
  });
});

describe('resume name check (AB-07)', () => {
  it('finds the name in the first lines, before contact separators', () => {
    const text = 'RESUME\nJane A. Doe | jane@example.test | 555 010 2000\nEngineer';
    const found = findResumeName(text);
    expect(found?.name).toBe('Jane A. Doe');
    expect(text.slice(found?.span[0], found?.span[1])).toBe('Jane A. Doe');
  });

  it('accepts all-caps names and skips headers, emails and lines with digits', () => {
    expect(findResumeName('Summary\nJOSÉ GARCÍA-LÓPEZ\n')?.name).toBe('JOSÉ GARCÍA-LÓPEZ');
    expect(findResumeName('jane@example.test\n123 Main St\nExperience')).toBeNull();
    expect(findResumeName('a\nb\nc\nd\ne\nJane Doe')).toBeNull();
  });

  it('matches through case, diacritics, middle names, initials and prefix nicknames', () => {
    const resume = (name: string) => ({ name, span: [0, name.length] as const });
    const account = { legalName: 'José Alexander García', displayName: null };
    expect(checkResumeName(resume('JOSE GARCIA'), account)).toBe('match');
    expect(checkResumeName(resume('José A. García'), account)).toBe('match');
    expect(
      checkResumeName(resume('Alex Garcia'), { legalName: 'Alexander Garcia', displayName: null }),
    ).toBe('match');
    expect(checkResumeName(resume('Maria Garcia'), account)).toBe('mismatch');
    expect(checkResumeName(resume('Jose Smith'), account)).toBe('mismatch');
    expect(
      checkResumeName(resume('Kim Lee'), { legalName: 'Kimberly Park', displayName: 'Kim Lee' }),
    ).toBe('match');
  });

  it('not_found when the resume has no name or the account has none to compare', () => {
    expect(checkResumeName(null, { legalName: 'Jane Doe', displayName: null })).toBe('not_found');
    expect(
      checkResumeName({ name: 'Jane Doe', span: [0, 8] }, { legalName: null, displayName: 'jd' }),
    ).toBe('not_found');
  });
});
