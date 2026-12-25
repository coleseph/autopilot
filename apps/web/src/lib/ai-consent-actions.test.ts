import { AI_CONSENT_VERSION } from '@autopilot/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const redirects: string[] = [];
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    redirects.push(to);
    throw new Error('NEXT_REDIRECT');
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('./session.js', () => ({ requireSession: () => Promise.resolve({ userId: 'u' }) }));
vi.mock('./server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
const answer = vi.fn();
const withdraw = vi.fn();
vi.mock('./ai-consent-api.js', () => ({
  answerAiConsent: (...a: unknown[]) => answer(...a) as unknown,
  withdrawAiConsent: () => withdraw() as unknown,
}));

const { answerConsentAction, withdrawConsentAction } =
  await import('../app/(app)/ai-consent-actions.js');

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

describe('AI consent actions (T-924)', () => {
  beforeEach(() => {
    redirects.length = 0;
    answer.mockReset();
    withdraw.mockReset();
  });
  const good = { answer: 'granted', version: String(AI_CONSENT_VERSION), returnTo: '/onboarding' };

  it('records the answer and goes back to where it was asked', async () => {
    answer.mockResolvedValue({ ok: true, value: {} });
    expect(await run(() => answerConsentAction(form(good)))).toBe('/onboarding?consent=granted');
    expect(answer).toHaveBeenCalledWith({}, 'granted', AI_CONSENT_VERSION);
    expect(await run(() => answerConsentAction(form({ ...good, returnTo: '/' })))).toBe('/');
  });

  it('refuses a bad form, and sends an unknown return path to Today', async () => {
    expect(await run(() => answerConsentAction(form({ ...good, answer: 'maybe' })))).toBe(
      '/onboarding?consent=invalid',
    );
    expect(answer).not.toHaveBeenCalled();
    answer.mockResolvedValue({ ok: true, value: {} });
    expect(
      await run(() => answerConsentAction(form({ ...good, returnTo: 'https://x.test' }))),
    ).toBe('/');
  });

  it('says the details changed on a refused version, and a plain failure otherwise', async () => {
    answer.mockResolvedValueOnce({ ok: true, value: 'stale' });
    expect(await run(() => answerConsentAction(form(good)))).toBe('/onboarding?consent=invalid');
    answer.mockResolvedValueOnce({ ok: false, reason: 'limit_reached' });
    expect(await run(() => answerConsentAction(form(good)))).toBe('/onboarding?consent=failed');
    answer.mockResolvedValueOnce({ ok: false, reason: 'unavailable' });
    expect(await run(() => answerConsentAction(form(good)))).toBe('/onboarding?consent=failed');
  });

  it('withdraws and says so, or reports a failure', async () => {
    withdraw.mockResolvedValueOnce({ ok: true, value: {} });
    expect(await run(() => withdrawConsentAction())).toBe('/settings/privacy?consent=withdrawn');
    withdraw.mockResolvedValueOnce({ ok: false, reason: 'unavailable' });
    expect(await run(() => withdrawConsentAction())).toBe('/settings/privacy?consent=failed');
  });
});
