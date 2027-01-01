import { beforeEach, describe, expect, it, vi } from 'vitest';

const redirects: string[] = [];
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    redirects.push(to);
    throw new Error('NEXT_REDIRECT');
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('../../../../lib/session.js', () => ({
  requireSession: () => Promise.resolve({ userId: 'u' }),
}));
vi.mock('../../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
const load = vi.fn();
const save = vi.fn();
vi.mock('../../../../lib/current-employer-api.js', () => ({
  loadCurrentEmployer: () => load() as unknown,
  saveCurrentEmployer: (...a: unknown[]) => save(...a) as unknown,
}));
const redeem = vi.fn();
vi.mock('../../../../lib/step-up.js', () => ({ redeemStepUp: () => redeem() as unknown }));
const start = vi.fn();
vi.mock('../../../../lib/support-api.js', () => ({ startStepUp: () => start() as unknown }));

const { saveEmployerAction, requestEmployerCodeAction } = await import('./actions.js');

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const run = async (fn: () => Promise<void>) => {
  await fn().catch((e: unknown) => {
    if (!(e instanceof Error) || e.message !== 'NEXT_REDIRECT') throw e;
  });
  return redirects.at(-1);
};
const stored = {
  answered: true,
  none: false,
  employers: [{ name: 'Acme', answer: 'never' }],
};

describe('current employer actions (T-998)', () => {
  beforeEach(() => {
    redirects.length = 0;
    load.mockReset().mockResolvedValue({ ok: true, value: stored });
    save.mockReset().mockResolvedValue({ ok: true, value: stored });
    redeem.mockReset().mockResolvedValue('');
    start.mockReset();
  });

  it('adds an employer with the plain save and goes back to where it was asked', async () => {
    const add = { kind: 'add', name: 'Globex', answer: 'usual' };
    expect(await run(() => saveEmployerAction(form(add)))).toBe('/settings/employer?saved=1');
    expect(save).toHaveBeenCalledWith(
      {},
      {
        none: false,
        client: 'web',
        employers: [
          { name: 'Acme', answer: 'never' },
          { name: 'Globex', answer: 'usual' },
        ],
      },
      null,
    );
    expect(
      await run(() => saveEmployerAction(form({ ...add, returnTo: '/settings/sending' }))),
    ).toBe('/settings/sending');
    expect(await run(() => saveEmployerAction(form({ ...add, returnTo: 'https://x.test' })))).toBe(
      '/settings/employer?saved=1',
    );
  });

  it('refuses a form that is not a change, or a change to a row that is not there', async () => {
    for (const f of [
      { kind: 'add', name: 'Globex', answer: 'maybe' },
      { kind: 'answer', index: 'x', answer: 'usual' },
      { kind: 'other' },
      { kind: 'add', name: '  ', answer: 'usual' },
      { kind: 'answer', index: '7', answer: 'usual' },
    ]) {
      expect(await run(() => saveEmployerAction(form(f)))).toBe('/settings/employer?error=invalid');
    }
    expect(save).not.toHaveBeenCalled();
  });

  it('T-998 AC 5: allowing an excluded employer goes to the step-up prompt, with a position and never a name', async () => {
    save.mockResolvedValue({ ok: true, value: 'needs_step_up' });
    const change = { kind: 'answer', index: '0', answer: 'usual' };
    const to = await run(() => saveEmployerAction(form(change)));
    expect(to).toBe('/settings/employer?stepup=answer&index=0&answer=usual');
    expect(to).not.toContain('Acme');
    save.mockResolvedValue({ ok: false, reason: 'step_up_required' });
    expect(await run(() => saveEmployerAction(form(change)))).toBe(
      '/settings/employer?stepup=answer&index=0&answer=usual',
    );
  });

  it('with the code redeemed it saves with the step-up grant, and says "no employer now" without a name', async () => {
    redeem.mockResolvedValue('cookie=1');
    await run(() => saveEmployerAction(form({ kind: 'none' })));
    expect(save).toHaveBeenCalledWith({}, { none: true, employers: [], client: 'web' }, 'cookie=1');
    expect(await run(() => saveEmployerAction(form({ kind: 'remove', index: '0' })))).toBe(
      '/settings/employer?error=invalid',
    );
  });

  it('says why a read or a save failed', async () => {
    load.mockResolvedValue({ ok: false, reason: 'signed_out' });
    expect(await run(() => saveEmployerAction(form({ kind: 'none' })))).toBe(
      '/settings/employer?error=signed_out',
    );
    load.mockResolvedValue({ ok: true, value: stored });
    save.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect(await run(() => saveEmployerAction(form({ kind: 'none' })))).toBe(
      '/settings/employer?error=unavailable',
    );
  });

  it('sends a code and carries the change, and reports a code that could not be sent', async () => {
    start.mockResolvedValue({ ok: true, value: { challengeId: 'ch 1' } });
    expect(
      await run(() =>
        requestEmployerCodeAction(form({ kind: 'answer', index: '0', answer: 'usual' })),
      ),
    ).toBe('/settings/employer?stepup=answer&index=0&answer=usual&challenge=ch%201');
    start.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect(await run(() => requestEmployerCodeAction(form({ kind: 'none' })))).toBe(
      '/settings/employer?error=unavailable',
    );
  });
});
