/**
 * The pace card on /onboarding (T-853 part 4): two equal choices, saved on the default profile, and
 * automatic sending is not one of them.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ redirect: () => undefined }));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('../../../lib/session.js', () => ({
  requireSession: () => Promise.resolve({ userId: 'u' }),
  getSession: () => Promise.resolve({ aiAllowed: true }),
}));
vi.mock('../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
let profiles: unknown = { ok: true, value: [] };
const update = vi.fn();
vi.mock('../../../lib/profiles-api.js', async (real) => ({
  ...(await real<object>()),
  loadProfiles: () => Promise.resolve(profiles),
  updateProfile: (...a: unknown[]) => update(...a) as unknown,
}));

const { onboardingPaceAction } = await import('./actions.js');
const { PaceCard } = await import('./evidence-cards.js');

const profile = (id: string, isDefault: boolean, archivedAt: string | null = null) => ({
  id,
  name: id,
  isDefault,
  archivedAt,
  autonomy: null,
  dailyCap: 3,
  weeklyCap: 10,
  fitThreshold: 70,
  contactEmailOverride: null,
});
const pace = (autonomy: string) => {
  const f = new FormData();
  f.set('autonomy', autonomy);
  return onboardingPaceAction({ ok: true, message: '' }, f);
};

describe('the pace card (T-853 part 4)', () => {
  beforeEach(() => {
    update.mockReset().mockResolvedValue({ ok: true, value: {} });
    profiles = { ok: true, value: [profile('old', false, '2026-12-01'), profile('main', true)] };
  });

  it('offers the two paces and never automatic sending', () => {
    const page = renderToStaticMarkup(<PaceCard />);
    expect(page).toContain('We prepare each one, you approve it');
    expect(page).toContain('I prepare each one myself');
    expect(page).not.toMatch(/automatic/i);
  });

  it('saves the pace on the default live profile, keeping its other settings', async () => {
    expect(await pace('manual')).toMatchObject({ ok: true });
    expect(update).toHaveBeenCalledWith({}, 'main', {
      name: 'main',
      autonomy: 'manual',
      dailyCap: 3,
      weeklyCap: 10,
      fitThreshold: 70,
      contactEmailOverride: null,
    });
  });

  it('refuses another pace, no profile, and passes on a failed load or save', async () => {
    expect(await pace('auto')).toMatchObject({ ok: false });
    profiles = { ok: true, value: [profile('old', true, '2026-12-01')] };
    expect(await pace('one_tap')).toMatchObject({ ok: false });
    profiles = { ok: false, reason: 'unavailable' };
    expect(await pace('one_tap')).toMatchObject({ ok: false });
    profiles = { ok: true, value: [profile('main', true)] };
    update.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect(await pace('one_tap')).toMatchObject({ ok: false });
    expect(update).toHaveBeenCalledTimes(1);
  });
});
