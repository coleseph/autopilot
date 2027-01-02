import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createFixtureReviewSource,
  FIXTURE_EXCLUDED_EMPLOYER_ID,
  FIXTURE_IN_APP_EXCLUDED_ID,
} from '../../../../review/fixture.js';

vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('../../../../lib/session.js', () => ({
  requireSession: () => Promise.resolve({ userId: 'u' }),
}));
const source = createFixtureReviewSource();
vi.mock('../../../../review/source.js', () => ({ getReviewSource: () => source }));

const { approveAction, sendInAppAction } = await import('./actions.js');

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const base = { applicationId: FIXTURE_EXCLUDED_EMPLOYER_ID, draftVersion: '1' };

describe('T-998 AC 9: approving by hand a job at the excluded employer', () => {
  // The source is shared: an approval from one test must not count in the next.
  beforeEach(() => {
    source.decisions.length = 0;
  });

  it('is refused without the confirmation, and nothing is approved', async () => {
    const out = await approveAction({ ok: true }, form(base));
    expect(out.ok).toBe(false);
    expect(out).toMatchObject({ summary: [expect.stringContaining('current employer')] });
    expect(source.decisions).not.toContain(`approve:${FIXTURE_EXCLUDED_EMPLOYER_ID}`);
  });

  it('goes through once the person confirmed', async () => {
    const out = await approveAction({ ok: true }, form({ ...base, confirmEmployer: 'yes' }));
    expect(out.ok).toBe(true);
    expect(source.decisions).toContain(`approve:${FIXTURE_EXCLUDED_EMPLOYER_ID}`);
  });
});

describe('T-998 AC 9: sending in the app to the excluded employer', () => {
  const press = {
    applicationId: FIXTURE_IN_APP_EXCLUDED_ID,
    draftVersion: '1',
    formVersionId: '66666666-6666-4666-8666-666666666666',
  };
  const sent = `send:${FIXTURE_IN_APP_EXCLUDED_ID}`;

  it('is refused without the confirmation, and nothing is sent', async () => {
    const out = await sendInAppAction({ ok: true }, form(press));
    expect(out).toMatchObject({
      ok: false,
      summary: [expect.stringContaining('current employer')],
    });
    expect(source.decisions).not.toContain(sent);
  });

  it('goes out once the person confirmed', async () => {
    const out = await sendInAppAction({ ok: true }, form({ ...press, confirmEmployer: 'yes' }));
    expect(out.ok).toBe(true);
    expect(source.decisions).toContain(sent);
  });
});
