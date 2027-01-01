/** Marking a reply wrong (T-1015 AC 5): only a real id and a category from the list reach the API. */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: unknown[][] = [];
let result: unknown = { ok: true, value: { application: 'moved', changed: true } };
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock('../../../../lib/session.js', () => ({ requireSession: () => Promise.resolve() }));
vi.mock('../../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../../lib/job-mail-api.js', () => ({
  correctJobMail: (...args: unknown[]) => {
    calls.push(args.slice(1));
    return Promise.resolve(result);
  },
}));

const { correctAction } = await import('./actions.js');
const ID = '11111111-1111-4111-8111-111111111111';
const form = (id: string, category: string) => {
  const f = new FormData();
  f.set('id', id);
  f.set('category', category);
  return f;
};

describe('correctAction (T-1015)', () => {
  beforeEach(() => {
    calls.length = 0;
    result = { ok: true, value: { application: 'moved', changed: true } };
  });

  it('sends a valid correction and shows what became of the application', async () => {
    await expect(correctAction(form(ID, 'rejection'))).rejects.toThrow(
      'redirect:/inbox/replies?notice=moved',
    );
    expect(calls).toEqual([[ID, 'rejection']]);
  });

  it('refuses an id that is not one, and a category that is not offered (a sign-in code included)', async () => {
    await expect(correctAction(form('x', 'other'))).rejects.toThrow('error=invalid');
    await expect(correctAction(form(ID, 'verification_code'))).rejects.toThrow('error=invalid');
    expect(calls).toEqual([]);
  });

  it('shows the API’s failure', async () => {
    result = { ok: false, reason: 'unavailable' };
    await expect(correctAction(form(ID, 'other'))).rejects.toThrow('error=unavailable');
  });

  it('T-1015 AC 6: each reply page, action and route has a parity row', () => {
    const parity = readFileSync(
      new URL('../../../../../../../docs/plan/mobile/tools/parity.py', import.meta.url),
      'utf8',
    );
    for (const needle of [
      '"inbox/replies"',
      '"inbox/replies/[id]"',
      'correctAction',
      'jobMail.list',
      'jobMail.open',
      'jobMail.correct',
    ])
      expect(parity).toContain(needle);
  });
});
