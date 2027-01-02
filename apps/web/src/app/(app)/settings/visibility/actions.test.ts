import { beforeEach, describe, expect, it, vi } from 'vitest';

const redirects: string[] = [];
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    redirects.push(to);
    throw new Error('NEXT_REDIRECT');
  },
}));
const revalidated: string[] = [];
vi.mock('next/cache', () => ({ revalidatePath: (p: string) => revalidated.push(p) }));
vi.mock('../../../../lib/session.js', () => ({
  requireSession: () => Promise.resolve({ userId: 'u' }),
}));
vi.mock('../../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
const save = vi.fn();
const renew = vi.fn();
const stop = vi.fn();
vi.mock('../../../../lib/visibility-api.js', () => ({
  saveVisibility: (...a: unknown[]) => save(...a) as unknown,
  renewVisibility: () => renew() as unknown,
  stopVisibility: () => stop() as unknown,
}));

const { saveVisibilityAction, renewVisibilityAction, stopVisibilityAction } =
  await import('./actions.js');

const run = async (fn: () => Promise<void>) => {
  await fn().catch((e: unknown) => {
    if (!(e instanceof Error) || e.message !== 'NEXT_REDIRECT') throw e;
  });
  return redirects.at(-1);
};
const COMPANY = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';

describe('let employers find me actions (T-975 part 4a)', () => {
  beforeEach(() => {
    redirects.length = 0;
    revalidated.length = 0;
    save.mockReset().mockResolvedValue({ ok: true, value: { changed: false, view: {} } });
    renew.mockReset().mockResolvedValue({ ok: true, value: {} });
    stop.mockReset().mockResolvedValue({ ok: true, value: {} });
  });

  it('refuses a save without the ticked warning and never calls the API', async () => {
    const f = new FormData();
    f.set('skills', 'on');
    expect(await run(() => saveVisibilityAction(f))).toBe('/settings/visibility?error=invalid');
    expect(save).not.toHaveBeenCalled();
  });

  it('saves the ticked facts and blocks, then comes back with a notice', async () => {
    const f = new FormData();
    f.set('warning', 'on');
    f.set('seenStatus', 'off');
    f.set('skills', 'on');
    f.set('region', 'on');
    f.set(`block:${COMPANY}`, 'current_job');
    expect(await run(() => saveVisibilityAction(f))).toBe('/settings/visibility?visibility=saved');
    expect(save).toHaveBeenCalledWith(
      {},
      {
        chosenFacts: {
          skills: true,
          region: true,
          workModes: false,
          relocationOk: false,
          activeThisMonth: false,
        },
        blocks: [{ companyId: COMPANY, source: 'current_job' }],
        seen: { status: 'off', blockedCompanyIds: [] },
      },
    );
    expect(revalidated).toEqual(['/settings/visibility']);
  });

  it('shows the reason when the API refuses a save, renew or stop', async () => {
    const refused = { ok: false, reason: 'rate_limited' };
    save.mockResolvedValue(refused);
    renew.mockResolvedValue(refused);
    stop.mockResolvedValue(refused);
    const f = new FormData();
    f.set('warning', 'on');
    f.set('seenStatus', 'off');
    expect(await run(() => saveVisibilityAction(f))).toBe(
      '/settings/visibility?error=rate_limited',
    );
    expect(await run(() => renewVisibilityAction())).toBe(
      '/settings/visibility?error=rate_limited',
    );
    expect(await run(() => stopVisibilityAction())).toBe('/settings/visibility?error=rate_limited');
    expect(revalidated).toEqual([]);
  });

  it('T-975 V1: a save that found visibility changed elsewhere says so, and a form without the seen state is refused', async () => {
    save.mockResolvedValue({ ok: true, value: { changed: true } });
    const f = new FormData();
    f.set('warning', 'on');
    f.set('seenStatus', 'active');
    expect(await run(() => saveVisibilityAction(f))).toBe(
      '/settings/visibility?visibility=changed',
    );
    const bare = new FormData();
    bare.set('warning', 'on');
    save.mockClear();
    expect(await run(() => saveVisibilityAction(bare))).toBe('/settings/visibility?error=invalid');
    expect(save).not.toHaveBeenCalled();
  });

  it('renews and stops with one call each', async () => {
    expect(await run(() => renewVisibilityAction())).toBe(
      '/settings/visibility?visibility=renewed',
    );
    expect(await run(() => stopVisibilityAction())).toBe('/settings/visibility?visibility=stopped');
    expect(renew).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
