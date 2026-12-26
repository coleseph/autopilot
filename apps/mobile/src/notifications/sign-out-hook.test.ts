import { beforeSignOut, runBeforeSignOut } from './sign-out-hook';

describe('work before sign-out (T-935 D3)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('T-935 part 2: every hook runs before sign-out continues, and a failing one does not stop it', async () => {
    const ran: string[] = [];
    const a = beforeSignOut(() => Promise.resolve(ran.push('a')));
    const b = beforeSignOut(() => Promise.reject(new Error('boom')));
    const c = beforeSignOut(() => Promise.resolve(ran.push('c')));
    await runBeforeSignOut();
    expect(ran.sort()).toEqual(['a', 'c']);
    for (const off of [a, b, c]) off();
    await runBeforeSignOut();
    expect(ran).toHaveLength(2);
  });

  it('T-935 part 2: a hook that never answers is dropped after the limit', async () => {
    jest.useFakeTimers();
    const off = beforeSignOut(() => new Promise(() => undefined));
    const done = runBeforeSignOut(1_000);
    await jest.advanceTimersByTimeAsync(1_000);
    await expect(done).resolves.toBeUndefined();
    off();
  });
});
