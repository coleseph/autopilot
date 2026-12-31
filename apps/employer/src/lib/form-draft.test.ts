import type { EmployerFormDraft } from '@autopilot/contracts/employer';
import { describe, expect, it } from 'vitest';
import { dayOf, endOfDay } from '../components/closing-date.js';
import { call } from './api.js';
import { cleaned, customQuestion, libraryQuestion, moved, withType } from './form-draft.js';
import { employerJobsPublish } from '@autopilot/contracts/employer';

describe('editing the application form (T-968 part 5)', () => {
  it('moves a question one step and never past an end', () => {
    const [a, b, c] = ['email', 'phone', 'city'].map(libraryQuestion);
    if (!a || !b || !c) throw new Error('unreachable');
    expect(moved([a, b, c], 0, 1)).toEqual([b, a, c]);
    expect(moved([a, b, c], 2, -1)).toEqual([a, c, b]);
    expect(moved([a, b, c], 0, -1)).toEqual([a, b, c]);
    expect(moved([a, b, c], 2, 1)).toEqual([a, b, c]);
  });

  it('a new question never reuses an id, because versions name answers by it', () => {
    const ids = new Set(Array.from({ length: 200 }, () => customQuestion('date').id));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9_-]{1,40}$/);
  });

  it('another type keeps the wording and drops what it cannot have', () => {
    const q = { ...customQuestion('number'), label: 'Years?', min: 0, max: 9 };
    const single = withType(q, 'single');
    expect(single).toMatchObject({ label: 'Years?', type: 'single', options: [] });
    expect('min' in single || 'max' in single).toBe(false);
    expect('options' in withType(single, 'date')).toBe(false);
  });

  it('sends choices without empty lines or repeats, and no empty help text', () => {
    const draft: EmployerFormDraft = {
      libraryVersion: 1,
      voluntaryBlock: false,
      questions: [
        { ...customQuestion('multi'), label: 'Tools', help: ' ', options: ['A', '', ' A ', 'B'] },
      ],
    };
    const [q] = cleaned(draft).questions;
    expect(q).toMatchObject({ options: ['A', 'B'] });
    expect(q !== undefined && 'help' in q).toBe(false);
  });

  it('a closing day is the end of that day where the employer is, and comes back as the same day', () => {
    for (const day of ['2027-01-31', '2027-03-14', '2027-11-07', '2028-02-29']) {
      const moment = endOfDay(day);
      const local = new Date(moment);
      expect([local.getHours(), local.getMinutes(), local.getSeconds()]).toEqual([23, 59, 59]);
      expect(dayOf(moment)).toBe(day);
    }
    expect(endOfDay('')).toBe('');
  });

  it('a refusal carries field codes on, and drops anything that is not a path and a code', async () => {
    const details = [
      { path: 'questions.own-1.salary_history', code: 'blocked_question' },
      { path: '<script>', code: 'blocked_question' },
      { path: 'pay', code: 'Some text from the API' },
      'x',
    ];
    const res = await call(
      employerJobsPublish,
      { params: { orgId: 'o', jobId: 'j' }, body: { flagReasons: [] } },
      {
        origin: 'http://api.test',
        cookieHeader: '',
        fetch: () =>
          Promise.resolve(
            Response.json(
              { error: { code: 'invalid_request', message: 'm', details } },
              { status: 400 },
            ),
          ),
      },
    );
    expect(res).toEqual({
      ok: false,
      status: 400,
      code: 'invalid_request',
      issues: [{ path: 'questions.own-1.salary_history', code: 'blocked_question' }],
    });
  });
});
