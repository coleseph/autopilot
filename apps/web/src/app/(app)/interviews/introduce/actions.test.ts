/** T-846: the three introduction actions word every refusal with one fixed sentence. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFixtureIntroduceSource } from '../../../../introduce/fixture.js';
import { registerIntroduceSource } from '../../../../introduce/source.js';
import { deleteIntro, dismissIntro, editIntro, requestIntro } from './actions.js';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../../../../lib/session.js', () => ({
  requireSession: () => Promise.resolve({ userId: 'u' }),
}));

const form = (o: Record<string, string>): FormData => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
const prev = { ok: true as const, message: '' };
const ID = '018f0000-0000-7000-8000-000000000001';

afterEach(() => {
  registerIntroduceSource(createFixtureIntroduceSource());
});

describe('introduction actions', () => {
  it('asks for a draft, edits it into a new version, and deletes a version', async () => {
    registerIntroduceSource(createFixtureIntroduceSource());
    const asked = await requestIntro(
      prev,
      form({ kind: 'intro_30', profileKey: 'default', words0: 'I like building things.' }),
    );
    expect(asked.ok).toBe(true);
    // The fixture gives the request the first id and its draft the second.
    const version = '018f0000-0000-7000-8000-000000000002';
    expect((await editIntro(prev, form({ versionId: version, text: 'My own words.' }))).ok).toBe(
      true,
    );
    expect((await deleteIntro(prev, form({ versionId: version }))).ok).toBe(true);
  });

  it('refuses a bad kind, a missing or long name, long words and a bad id, in fixed words', async () => {
    const bad = 'Please say that another way and try again.';
    expect(await requestIntro(prev, form({ kind: 'nope', profileKey: 'p' }))).toEqual({
      ok: false,
      message: bad,
    });
    expect((await requestIntro(prev, form({ kind: 'gap', profileKey: '' }))).ok).toBe(false);
    expect((await requestIntro(prev, form({ kind: 'gap', profileKey: 'x'.repeat(41) }))).ok).toBe(
      false,
    );
    expect(
      (await requestIntro(prev, form({ kind: 'gap', profileKey: 'p', words0: 'w'.repeat(601) })))
        .ok,
    ).toBe(false);
    expect((await editIntro(prev, form({ versionId: 'nope', text: 'x' }))).ok).toBe(false);
    expect((await editIntro(prev, form({ versionId: ID, text: '' }))).ok).toBe(false);
    expect((await deleteIntro(prev, form({ versionId: 'nope' }))).ok).toBe(false);
  });

  it('words a failed call without saying what happened', async () => {
    const fixture = createFixtureIntroduceSource();
    registerIntroduceSource({
      ...fixture,
      request: () => Promise.resolve({ ok: false, reason: 'limit_reached' }),
      edit: () => Promise.resolve({ ok: false, reason: 'not_found' }),
      remove: () => Promise.resolve({ ok: false, reason: 'unavailable' }),
    });
    expect((await requestIntro(prev, form({ kind: 'intro_30', profileKey: 'p' }))).message).toBe(
      'Wait for your other drafts to finish first.',
    );
    expect((await editIntro(prev, form({ versionId: ID, text: 'x' }))).message).toBe(
      'That answer is gone. Reload the page.',
    );
    expect((await deleteIntro(prev, form({ versionId: ID }))).message).toBe(
      'Something went wrong. Nothing was changed. Try again.',
    );
  });

  it('dismisses a finished request, refuses a bad id, and is calm about one that is gone', async () => {
    registerIntroduceSource(createFixtureIntroduceSource());
    // A reason kind with no words is refused by the fixture at once, so it is a finished request.
    await requestIntro(prev, form({ kind: 'gap', profileKey: 'default' }));
    const refused = '018f0000-0000-7000-8000-000000000001';
    expect((await dismissIntro(prev, form({ requestId: 'nope' }))).ok).toBe(false);
    expect((await dismissIntro(prev, form({ requestId: refused }))).ok).toBe(true);
    expect((await dismissIntro(prev, form({ requestId: refused }))).ok).toBe(false);
  });
});
