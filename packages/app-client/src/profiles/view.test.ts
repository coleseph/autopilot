import { describe, expect, it } from 'vitest';
import {
  decodeIssues,
  encodeIssues,
  failureText,
  fieldErrors,
  intentLabel,
  issueText,
  profileCard,
  sortProfiles,
} from './view.js';

const profile = (over: Record<string, unknown> = {}) =>
  ({
    id: 'p1',
    name: 'Main',
    isDefault: false,
    archivedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    autonomy: null,
    dailyCap: null,
    weeklyCap: null,
    titles: [],
    resumeVariants: [],
    ...over,
  }) as never;

describe('profile wording (T-905)', () => {
  it('words the autonomy, the limits, the titles and the resumes of a card', () => {
    const bare = profileCard(profile());
    expect(bare).toMatchObject({
      archived: false,
      autonomy: expect.stringContaining('account setting') as unknown,
      caps: 'Uses your account limits.',
      titles: 'No target titles yet.',
      resumes: 'No resume yet.',
    });
    const full = profileCard(
      profile({
        autonomy: 'manual',
        dailyCap: 3,
        weeklyCap: null,
        titles: [{}, {}],
        resumeVariants: [{}],
        archivedAt: '2026-12-02T00:00:00.000Z',
      }),
    );
    expect(full.autonomy).toContain('Manual');
    expect(full.caps).toBe('Up to 3 a day and your account limit a week.');
    expect(full.titles).toBe('2 target titles');
    expect(full.resumes).toBe('1 resume');
    expect(full.archived).toBe(true);
    expect(profileCard(profile({ autonomy: 'nonsense' })).autonomy).toContain('account setting');
    expect(profileCard(profile({ dailyCap: null, weeklyCap: 9 })).caps).toBe(
      'Up to your account limit a day and 9 a week.',
    );
  });

  it('lists the default first, then newest first, and archived last', () => {
    const a = profile({ id: 'a', createdAt: '2026-12-01T00:00:00.000Z' });
    const b = profile({ id: 'b', createdAt: '2026-12-05T00:00:00.000Z' });
    const d = profile({ id: 'd', isDefault: true, createdAt: '2026-11-01T00:00:00.000Z' });
    const z = profile({ id: 'z', archivedAt: '2026-12-06T00:00:00.000Z' });
    const same = profile({ id: 'same', createdAt: '2026-12-01T00:00:00.000Z' });
    expect(sortProfiles([z, a, b, d]).map((p) => (p as { id: string }).id)).toEqual([
      'd',
      'b',
      'a',
      'z',
    ]);
    expect(sortProfiles([a, same]).map((p) => (p as { id: string }).id)).toEqual(['a', 'same']);
  });

  it('turns issue codes into plain text, and unknown ones into the general text', () => {
    expect(issueText('definitely_not_a_code')).toBe(issueText('another_unknown'));
    expect(failureText('definitely_not_a_reason')).toContain('Nothing was changed');
    expect(failureText('unavailable')).toContain('unavailable');
    expect(intentLabel('salary_expectation')).toBe('Salary expectation');
    expect(intentLabel('_')).toBe('_');
  });

  it('keeps the first message per field, and round-trips only codes of known fields', () => {
    const issues = [
      { path: 'body.name', code: 'too_small' },
      { path: 'body.name', code: 'too_big' },
      { path: 'body.dailyCap', code: 'Not A Code!' },
      { path: 'body.unknownField', code: 'too_small' },
      { path: '', code: 'too_small' },
    ] as never;
    expect(Object.keys(fieldErrors(issues)).sort()).toEqual(['dailyCap', 'name', 'unknownField']);
    const encoded = encodeIssues(issues);
    expect(encoded.split(',').filter((p) => p.startsWith('name.'))).toHaveLength(1);
    expect(Object.keys(decodeIssues(encoded))).toContain('name');
    expect(decodeIssues(undefined)).toEqual({});
    expect(decodeIssues('x'.repeat(201))).toEqual({});
    expect(decodeIssues('nofield,unknown.code,name')).toEqual({});
  });
});
