import { describe, expect, it } from 'vitest';
import { FIELD, prefsBodyFromForm } from './view.js';

const form = (values: Record<string, string>) => ({
  get: (name: string) => values[name],
  has: (name: string) => name in values,
});

describe('notification settings form (T-905)', () => {
  it('names the field behind each refusal: quiet start, quiet end, hour and time zone', () => {
    const ok = {
      [FIELD.digestHour]: '8',
      [FIELD.quietStart]: '22:00',
      [FIELD.quietEnd]: '07:00',
      [FIELD.timezone]: 'UTC',
    };
    expect(prefsBodyFromForm(form(ok)).ok).toBe(true);
    const bad = (over: Record<string, string>) => {
      const r = prefsBodyFromForm(form({ ...ok, ...over }));
      return r.ok ? [] : Object.keys(r.fieldErrors);
    };
    expect(bad({ [FIELD.quietStart]: 'late' })).toContain(FIELD.quietStart);
    expect(bad({ [FIELD.quietEnd]: 'late' })).toContain(FIELD.quietEnd);
    expect(bad({ [FIELD.digestHour]: '99' })).toContain(FIELD.digestHour);
    expect(bad({ [FIELD.timezone]: '' })).toContain(FIELD.timezone);
  });
});
