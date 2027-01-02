import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createFixtureReviewSource,
  FIXTURE_EXCLUDED_EMPLOYER_ID,
} from '../../../../review/fixture.js';

vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('../../../../lib/session.js', () => ({
  requireSession: () => Promise.resolve({ userId: 'u' }),
}));
const source = createFixtureReviewSource();
vi.mock('../../../../review/source.js', () => ({ getReviewSource: () => source }));

const { approveAction } = await import('./actions.js');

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
