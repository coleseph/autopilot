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
const create = vi.fn();
const patch = vi.fn();
const del = vi.fn();
vi.mock('../../../../lib/saved-searches-api.js', () => ({
  createSavedSearch: (...a: unknown[]) => create(...a) as unknown,
  patchSavedSearch: (...a: unknown[]) => patch(...a) as unknown,
  deleteSavedSearch: (...a: unknown[]) => del(...a) as unknown,
}));

const { createSavedSearchAction, pauseSavedSearchAction, deleteSavedSearchAction } =
  await import('./actions.js');

const ID = '11111111-1111-4111-8111-111111111111';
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

describe('saved search actions (T-963)', () => {
  beforeEach(() => {
    redirects.length = 0;
    for (const m of [create, patch, del]) m.mockReset().mockResolvedValue({ ok: true, value: {} });
  });

  it('saves a search without the name or the words ever reaching the address', async () => {
    const to = await run(() =>
      createSavedSearchAction(form({ name: 'Secret name', q: 'secret words', cadence: 'daily' })),
    );
    expect(to).toBe('/jobs/saved?saved=1');
    expect(create).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ name: 'Secret name', filters: { q: 'secret words' } }),
    );
  });

  it('refuses a blank name before calling the API, and shows the API failure as a closed reason', async () => {
    expect(await run(() => createSavedSearchAction(form({ name: '', cadence: 'daily' })))).toBe(
      '/jobs/saved?error=invalid',
    );
    expect(create).not.toHaveBeenCalled();
    create.mockResolvedValue({ ok: false, reason: 'limit_reached' });
    expect(await run(() => createSavedSearchAction(form({ name: 'x', cadence: 'daily' })))).toBe(
      '/jobs/saved?error=limit_reached',
    );
  });

  it('pauses and resumes by id, and ignores an id that is not a uuid', async () => {
    expect(await run(() => pauseSavedSearchAction(form({ id: ID, paused: 'true' })))).toBe(
      '/jobs/saved',
    );
    expect(patch).toHaveBeenCalledWith({}, ID, { paused: true });
    await run(() => pauseSavedSearchAction(form({ id: ID, paused: 'false' })));
    expect(patch).toHaveBeenLastCalledWith({}, ID, { paused: false });
    expect(await run(() => pauseSavedSearchAction(form({ id: 'nope' })))).toBe(
      '/jobs/saved?error=invalid',
    );
    patch.mockResolvedValue({ ok: false, reason: 'not_found' });
    expect(await run(() => pauseSavedSearchAction(form({ id: ID })))).toBe(
      '/jobs/saved?error=not_found',
    );
  });

  it('deletes by id', async () => {
    expect(await run(() => deleteSavedSearchAction(form({ id: ID })))).toBe(
      '/jobs/saved?deleted=1',
    );
    expect(del).toHaveBeenCalledWith({}, ID);
    expect(await run(() => deleteSavedSearchAction(form({ id: 'x' })))).toBe(
      '/jobs/saved?error=invalid',
    );
    del.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect(await run(() => deleteSavedSearchAction(form({ id: ID })))).toBe(
      '/jobs/saved?error=unavailable',
    );
  });
});
