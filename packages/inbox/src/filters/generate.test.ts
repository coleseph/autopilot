import { describe, expect, it } from 'vitest';
import { loadLabelled } from '../classifier/labelled.js';
import {
  buildFilters,
  FilterConfigError,
  generateMailFiltersXml,
  validateFilterConfig,
} from './generate.js';
import { renderSetupGuide } from './guide.js';
import {
  ATS_SENDER_DOMAINS,
  PROTECTED_TERMS,
  REJECTION_EXCLUDES,
  REJECTION_PHRASES,
} from './lexicons.js';

const cfg = { plusAddress: 'you+jobs@gmail.com' };

/** Minimal structural check of the Gmail filter feed: well-formed, known elements and attributes only. */
function assertFeedSchema(xml: string): number {
  expect(xml.startsWith("<?xml version='1.0' encoding='UTF-8'?>\n<feed ")).toBe(true);
  const stack: string[] = [];
  const allowed = new Set(['feed', 'title', 'entry', 'category', 'content', 'apps:property']);
  const props = new Set([
    'hasTheWord',
    'label',
    'shouldSkipInbox',
    'shouldNeverSpam',
    'shouldMarkAsRead',
  ]);
  let entries = 0;
  for (const m of xml.matchAll(/<(\/?)([a-zA-Z:]+)([^<>]*?)(\/?)>/g)) {
    const [, close, name = '', attrs = '', selfClose] = m;
    if (name === 'xml') continue;
    expect(allowed.has(name), `unknown element ${name}`).toBe(true);
    if (close) expect(stack.pop()).toBe(name);
    else if (!selfClose) stack.push(name);
    if (name === 'entry' && !close) entries++;
    if (name === 'apps:property' && !close) {
      const prop = /name='([^']+)'/.exec(attrs)?.[1] ?? '';
      expect(props.has(prop), `unknown property ${prop}`).toBe(true);
      expect(attrs).toMatch(/value='[^']*'\s*$/);
    }
  }
  expect(stack).toEqual([]);
  // Attribute values never contain a raw quote, ampersand or angle bracket.
  for (const m of xml.matchAll(/value='([^']*)'/g))
    expect(m[1]).not.toMatch(/[<>']|&(?!(amp|lt|gt|quot|apos);)/);
  return entries;
}

describe('generateMailFiltersXml', () => {
  it('matches the reviewed snapshot', async () => {
    await expect(generateMailFiltersXml(cfg)).toMatchFileSnapshot(
      './__snapshots__/mailFilters.xml',
    );
  });

  it('is valid against the feed schema and has three filters', () => {
    expect(assertFeedSchema(generateMailFiltersXml(cfg))).toBe(3);
  });

  it('is deterministic and normalizes case and whitespace', () => {
    expect(generateMailFiltersXml({ plusAddress: '  You+Jobs@Gmail.com ' })).toBe(
      generateMailFiltersXml(cfg),
    );
  });

  it('interview, assessment and offer phrases never appear in the skip-inbox filter (AC 2)', () => {
    const all = buildFilters(cfg);
    const skip = all.filter((f) => f.properties.some(([k]) => k === 'shouldSkipInbox'));
    expect(skip).toHaveLength(1);
    for (const f of skip) {
      const q = f.query.toLowerCase();
      for (const t of PROTECTED_TERMS) expect(q, `contains "${t}"`).not.toContain(t);
    }
    // Only the rejection filter skips the inbox; the catch-all filters keep mail visible.
    for (const f of all.filter((x) => !skip.includes(x)))
      expect(f.properties.some(([k]) => k === 'shouldSkipInbox')).toBe(false);
  });

  it('every shipped rejection phrase passes validation', () => {
    expect(() =>
      validateFilterConfig({ ...cfg, rejectionPhrases: REJECTION_PHRASES }),
    ).not.toThrow();
    expect(() => validateFilterConfig({ ...cfg, atsDomains: ATS_SENDER_DOMAINS })).not.toThrow();
  });

  it('rejects a rejection phrase containing a protected term', () => {
    for (const bad of [
      'unable to offer you the role',
      'we would like to schedule an interview',
      'your assessment results',
      'next steps in the process',
      'verification code',
    ])
      expect(() => validateFilterConfig({ ...cfg, rejectionPhrases: [bad] })).toThrow(
        FilterConfigError,
      );
  });

  it('rejects injection through domains, phrases and the address', () => {
    const bad = [
      { ...cfg, rejectionPhrases: ['nice" OR "interview'] },
      { ...cfg, rejectionPhrases: ['x) OR (subject'] },
      { ...cfg, rejectionPhrases: ["it's <b>no</b>"] },
      { ...cfg, atsDomains: ['evil.com) OR from:(bank.com'] },
      { ...cfg, atsDomains: ['a.com OR b.com'] },
      { ...cfg, atsDomains: [] },
      { plusAddress: 'you@gmail.com' },
      { plusAddress: 'you+a b@gmail.com' },
      { plusAddress: "you+x'@gmail.com" },
    ];
    for (const b of bad) expect(() => generateMailFiltersXml(b)).toThrow(FilterConfigError);
  });

  it('escapes XML special characters in attribute values', () => {
    const xml = generateMailFiltersXml({
      ...cfg,
      rejectionPhrases: ["we're sorry, no", 'not a fit, sorry'],
    });
    expect(xml).toContain('we&apos;re sorry, no');
    assertFeedSchema(xml);
  });

  it('the setup guide mentions the address and every import step', () => {
    const g = renderSetupGuide('you+jobs@gmail.com');
    expect(g).toContain('you+jobs@gmail.com');
    for (const s of ['Import filters', 'Choose file', 'Create filters', 'Autopilot/Closed'])
      expect(g).toContain(s);
  });
});

describe('T-1017 AC 4: the rejection filter matches no interview or assessment message of the labelled set', () => {
  /** The filter's own rule: a phrase is in the text, and no excluded word or phrase is. */
  const filed = (text: string): boolean => {
    const t = text.toLowerCase();
    return (
      REJECTION_PHRASES.some((p) => t.includes(p)) &&
      !REJECTION_EXCLUDES.some((e) => new RegExp(`\\b${e}`, 'u').test(t))
    );
  };
  const rows = loadLabelled();

  it('files none of 225 interview and assessment messages, and still files most rejections', () => {
    const mustStay = rows.filter(
      (r) => r.label === 'interview_scheduling' || r.label === 'assessment_action',
    );
    expect(mustStay.length).toBeGreaterThan(200);
    expect(mustStay.filter((r) => filed(`${r.subject} ${r.text}`)).map((r) => r.id)).toEqual([]);
    const rejections = rows.filter((r) => r.label === 'rejection');
    expect(rejections.filter((r) => filed(`${r.subject} ${r.text}`)).length).toBeGreaterThanOrEqual(
      50,
    );
  });

  it('puts the excluded words in the rejection filter, and nowhere else', () => {
    const [all, ats, closed] = buildFilters(cfg);
    expect(closed?.query).toContain('-(talk OR connect OR meet');
    expect(closed?.query).toContain('"different team"');
    expect(all?.query).not.toContain('talk');
    expect(ats?.query).not.toContain('talk');
  });
});
