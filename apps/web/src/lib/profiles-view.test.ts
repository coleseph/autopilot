import type { Profile } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import {
  decodeIssues,
  encodeIssues,
  fieldErrors,
  addTitle,
  isId,
  issueText,
  optionalNumber,
  removeTitle,
  titleIds,
  profileCard,
  sortProfiles,
} from './profiles-view.js';

const ID = '11111111-1111-4111-8111-111111111111';
const base: Profile = {
  id: ID,
  name: 'Backend',
  isDefault: false,
  autonomy: null,
  dailyCap: null,
  weeklyCap: null,
  fitThreshold: null,
  contactEmailOverride: null,
  archivedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  titles: [],
  resumeVariants: [],
};

describe('profile card', () => {
  it('says plainly what is not set yet', () => {
    const c = profileCard(base);
    expect(c.titles).toBe('No target titles yet.');
    expect(c.resumes).toBe('No resume yet.');
    expect(c.caps).toBe('Uses your account limits.');
    expect(c.autonomy).toMatch(/account setting/);
  });

  it('describes caps, autonomy and counts', () => {
    const c = profileCard({
      ...base,
      autonomy: 'one_tap',
      dailyCap: 5,
      weeklyCap: 20,
      titles: [{ titleId: ID, title: 'Engineer', seniorityLevelId: null, priority: null }],
      resumeVariants: [
        { id: ID, label: 'A', isPrimary: true },
        { id: ID, label: 'B', isPrimary: false },
      ],
    });
    expect(c.autonomy).toMatch(/^One-tap/);
    expect(c.caps).toBe('Up to 5 a day and 20 a week.');
    expect(c.titles).toBe('1 target title');
    expect(c.resumes).toBe('2 resumes');
  });
});

describe('sortProfiles', () => {
  it('puts the default first, archived last, newest first between', () => {
    const mk = (id: string, over: Partial<Profile>): Profile => ({
      ...base,
      id,
      name: id,
      ...over,
    });
    const sorted = sortProfiles([
      mk('old', { createdAt: '2026-01-01T00:00:00.000Z' }),
      mk('gone', { archivedAt: '2026-06-01T00:00:00.000Z' }),
      mk('new', { createdAt: '2026-11-01T00:00:00.000Z' }),
      mk('def', { isDefault: true, createdAt: '2025-01-01T00:00:00.000Z' }),
    ]);
    expect(sorted.map((p) => p.name)).toEqual(['def', 'new', 'old', 'gone']);
  });
});

describe('field issues (AC 2)', () => {
  it('maps the API issues to one sentence per field, by top-level name', () => {
    expect(
      fieldErrors([
        { path: 'body.name', code: 'too_small' },
        { path: 'body.name', code: 'too_big' },
        { path: 'dailyCap', code: 'too_big' },
        { path: 'weeklyCap', code: 'something_new' },
      ]),
    ).toEqual({
      name: issueText('too_small'),
      dailyCap: issueText('too_big'),
      weeklyCap: 'Check this value and try again.',
    });
  });

  it('carries only codes through a redirect and ignores anything else coming back', () => {
    const encoded = encodeIssues([
      { path: 'body.name', code: 'too_small' },
      { path: 'body.unknownField', code: 'too_small' },
      { path: 'dailyCap', code: '<script>' },
    ]);
    expect(encoded).toBe('name.too_small,dailyCap.invalid');
    expect(decodeIssues(encoded)).toEqual({
      name: issueText('too_small'),
      dailyCap: 'Check this value and try again.',
    });
    expect(decodeIssues('evil.too_small,name.<b>')).toEqual({
      name: 'Check this value and try again.',
    });
    expect(decodeIssues('x'.repeat(500))).toEqual({});
    expect(decodeIssues(undefined)).toEqual({});
  });
});

describe('profile detail helpers (T-721)', () => {
  it('orders titles by priority and adds or removes without duplicates', () => {
    const t = (titleId: string, priority: number | null) => ({
      titleId,
      title: titleId,
      seniorityLevelId: null,
      priority,
    });
    const p = { titles: [t('b', 2), t('c', null), t('a', 1)] } as unknown as Profile;
    expect(titleIds(p)).toEqual(['a', 'b', 'c']);
    expect(addTitle(['a'], 'a')).toEqual(['a']);
    expect(addTitle(['a'], 'b')).toEqual(['a', 'b']);
    expect(removeTitle(['a', 'b'], 'a')).toEqual(['b']);
  });

  it('reads optional numbers: blank clears, text is refused before it is sent', () => {
    expect(optionalNumber('  ')).toBeNull();
    expect(optionalNumber('7')).toBe(7);
    expect(optionalNumber('abc')).toBe('invalid');
    expect(isId(ID)).toBe(true);
    expect(isId('../x')).toBe(false);
  });
});
