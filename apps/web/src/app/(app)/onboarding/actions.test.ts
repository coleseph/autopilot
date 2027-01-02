/**
 * The resume and fact-review cards' actions on the onboarding page (T-853 part 3): each ends on its
 * own card with a closed reason, and nothing the person typed or uploaded reaches the address.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const redirects: string[] = [];
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    redirects.push(to);
    throw new Error('NEXT_REDIRECT');
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('../../../lib/session.js', () => ({
  requireSession: () => Promise.resolve({ userId: 'u' }),
}));
vi.mock('../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
const startImport = vi.fn();
const patchFact = vi.fn();
vi.mock('../../../lib/experience-api.js', () => ({
  startImport: (...a: unknown[]) => startImport(...a) as unknown,
  patchFact: (...a: unknown[]) => patchFact(...a) as unknown,
}));

const { onboardingImportAction, onboardingFactAction } = await import('./actions.js');

const ID = '11111111-1111-4111-8111-111111111111';
const run = async (fn: () => Promise<void>) => {
  await fn().catch((e: unknown) => {
    if (!(e instanceof Error) || e.message !== 'NEXT_REDIRECT') throw e;
  });
  return redirects.at(-1);
};
const upload = (name: string, bytes = 'resume text') => {
  const f = new FormData();
  f.set('resume', new File([bytes], name, { type: 'application/octet-stream' }));
  return f;
};
const fact = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

describe('onboarding resume and fact actions (T-853 part 3)', () => {
  beforeEach(() => {
    redirects.length = 0;
    startImport.mockReset();
    patchFact.mockReset().mockResolvedValue({ ok: true, value: {} });
  });

  it('imports a resume and comes back to the resume card with the import id', async () => {
    startImport.mockResolvedValue({ ok: true, value: { status: 'accepted', importId: ID } });
    expect(await run(() => onboardingImportAction(upload('cv.pdf')))).toBe(
      `/onboarding?import=${ID}#resume`,
    );
    expect(startImport).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ filename: 'cv.pdf', contentType: 'application/pdf' }),
    );
  });

  it('refuses a missing, empty or unknown file before calling the API', async () => {
    expect(await run(() => onboardingImportAction(new FormData()))).toBe(
      '/onboarding?resume=import_type#resume',
    );
    expect(await run(() => onboardingImportAction(upload('cv.pdf', '')))).toBe(
      '/onboarding?resume=import_type#resume',
    );
    expect(await run(() => onboardingImportAction(upload('cv.exe')))).toBe(
      '/onboarding?resume=import_type#resume',
    );
    expect(startImport).not.toHaveBeenCalled();
  });

  it('says why an import did not go through', async () => {
    startImport.mockResolvedValueOnce({ ok: false, reason: 'unavailable' });
    expect(await run(() => onboardingImportAction(upload('cv.docx')))).toBe(
      '/onboarding?resume=unavailable#resume',
    );
    startImport.mockResolvedValueOnce({ ok: true, value: { status: 'not_clean' } });
    expect(await run(() => onboardingImportAction(upload('cv.pdf')))).toBe(
      '/onboarding?resume=import_not_clean#resume',
    );
    startImport.mockResolvedValueOnce({ ok: true, value: { status: 'still_checking' } });
    expect(await run(() => onboardingImportAction(upload('cv.pdf')))).toBe(
      '/onboarding?resume=import_checking#resume',
    );
  });

  it('confirms a fact or sets it never to be used, one switch per button', async () => {
    expect(await run(() => onboardingFactAction(fact({ factId: ID, flag: 'verified' })))).toBe(
      '/onboarding?facts=verified#facts',
    );
    expect(patchFact).toHaveBeenLastCalledWith({}, ID, { verified: true });
    expect(await run(() => onboardingFactAction(fact({ factId: ID, flag: 'neverUse' })))).toBe(
      '/onboarding?facts=never#facts',
    );
    expect(patchFact).toHaveBeenLastCalledWith({}, ID, { neverUse: true });
  });

  it('refuses a bad id or flag, and shows the API failure as a closed reason', async () => {
    expect(await run(() => onboardingFactAction(fact({ factId: 'x', flag: 'verified' })))).toBe(
      '/onboarding?facts=invalid#facts',
    );
    expect(await run(() => onboardingFactAction(fact({ factId: ID, flag: 'delete' })))).toBe(
      '/onboarding?facts=invalid#facts',
    );
    expect(patchFact).not.toHaveBeenCalled();
    patchFact.mockResolvedValueOnce({ ok: false, reason: 'not_found' });
    expect(await run(() => onboardingFactAction(fact({ factId: ID, flag: 'verified' })))).toBe(
      '/onboarding?facts=not_found#facts',
    );
  });
});
