import { describe, expect, it } from 'vitest';
import type { ProvenanceContext } from '../provenance/types.js';
import { splitSentences, validateCoverEdit, type CoverEditContext } from './validate-edit.js';

const provenance: ProvenanceContext = {
  facts: [
    {
      id: 'f1',
      itemId: 'r1',
      text: 'Reduced p95 latency by 40% by moving hot reads to a Redis cache',
      tools: ['Redis'],
    },
    {
      id: 'f2',
      itemId: 'r2',
      text: 'Built a billing pipeline on Kafka consumers',
      tools: ['Kafka'],
    },
  ],
  roles: [],
  userSkills: [],
  postingTerms: [],
  bannedPhrases: ['passionate'],
  voice: { avoidEmDash: false, avoidExclamation: true, avoidFirstPerson: false },
};
const ctx = (over: Partial<CoverEditContext> = {}): CoverEditContext => ({
  provenance,
  posting: {
    company: 'Globex',
    title: 'Backend Engineer',
    summary: 'Globex builds payments infrastructure for 12000 merchants.',
    terms: [],
  },
  ...over,
});
const FRAME = (body: string): string => `Dear Hiring Team,\n\n${body}\n\nSincerely,\nSam Rivera`;
const GOOD = 'I reduced p95 latency by 40% by moving hot reads to a Redis cache.';

describe('validateCoverEdit', () => {
  it('accepts a supported experience sentence and a plain context sentence', () => {
    const r = validateCoverEdit(
      {
        text: FRAME(`Globex builds payments infrastructure for 12000 merchants. ${GOOD}`),
        factIds: ['f1'],
      },
      ctx(),
    );
    expect(r.issues).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('rejects an unsupported number and points at it, without echoing the text', () => {
    const text = FRAME('I reduced p95 latency by 90% by moving hot reads to a Redis cache.');
    const r = validateCoverEdit({ text, factIds: ['f1'] }, ctx());
    expect(r.ok).toBe(false);
    const bad = r.issues.find((i) => i.code === 'invented_number');
    expect(bad?.path).toBe('coverLetter.sentences[0]');
    expect(text.slice(bad?.span.start, bad?.span.end)).toBe('90');
    expect(JSON.stringify(r)).not.toContain('Redis');
  });

  it('rejects a tool the cited facts do not name', () => {
    const r = validateCoverEdit(
      { text: FRAME('I moved hot reads to a Memcached cache.'), factIds: ['f1'] },
      ctx(),
    );
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.severity === 'block')).toBe(true);
  });

  it('rejects past work at an employer no cited fact names', () => {
    const r = validateCoverEdit(
      { text: FRAME(`I worked at Initech on payments. ${GOOD}`), factIds: ['f1'] },
      ctx(),
    );
    expect(r.ok).toBe(false);
  });

  it('rejects a claim about the user dressed as a context sentence', () => {
    const r = validateCoverEdit(
      { text: FRAME(`I led the payments team at Globex. ${GOOD}`), factIds: ['f1'] },
      ctx(),
    );
    expect(r.ok).toBe(false);
  });

  it('rejects a banned phrase', () => {
    const r = validateCoverEdit(
      { text: FRAME(`I am passionate about caches. ${GOOD}`), factIds: ['f1'] },
      ctx(),
    );
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.code === 'banned_phrase')).toBe(true);
  });

  it('rejects a fact id that is not in the user’s facts (another user’s, or unknown)', () => {
    const r = validateCoverEdit({ text: FRAME(GOOD), factIds: ['f1', 'someone-elses'] }, ctx());
    expect(r.ok).toBe(false);
    expect(r.issues).toContainEqual(
      expect.objectContaining({ code: 'unknown_fact', path: 'coverLetter.factIds' }),
    );
  });

  it('needs at least one supported experience sentence', () => {
    const r = validateCoverEdit(
      { text: FRAME('Globex builds payments infrastructure for 12000 merchants.'), factIds: [] },
      ctx(),
    );
    expect(r.ok).toBe(false);
    expect(r.issues).toContainEqual(expect.objectContaining({ code: 'uncited' }));
  });

  it('holds the body to the length limit, not the greeting or sign-off', () => {
    const long = Array.from({ length: 400 }, () => 'word').join(' ');
    const r = validateCoverEdit({ text: FRAME(`${GOOD} ${long}.`), factIds: ['f1'] }, ctx());
    expect(r.issues).toContainEqual(expect.objectContaining({ code: 'too_long' }));
  });

  it('does not check the fixed greeting and sign-off', () => {
    const r = validateCoverEdit(
      { text: `Dear Ms. Patel,\n\n${GOOD}\n\nBest regards,\nSam`, factIds: ['f1'] },
      ctx(),
    );
    expect(r.ok).toBe(true);
  });
});

describe('splitSentences', () => {
  it('splits on terminators followed by a break and keeps offsets', () => {
    const t = 'One two. Three four! Five?';
    const out = splitSentences(t);
    expect(out.map((p) => p.text)).toEqual(['One two.', 'Three four!', 'Five?']);
    for (const p of out) expect(t.slice(p.start, p.start + p.text.length)).toBe(p.text);
  });
  it('does not split inside a decimal or a version number', () => {
    expect(splitSentences('Cut p95 by 4.5 percent on v1.2 clusters.')).toHaveLength(1);
  });
});
