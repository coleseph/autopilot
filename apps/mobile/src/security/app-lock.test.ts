import { createAppLock, LOCK_AFTER_MS, type AppLockDeps } from './app-lock';

jest.mock('expo-local-authentication', () => ({}));

function rig(enabled: boolean, passes = true) {
  let now = 0;
  const cleared: number[] = [];
  const deps: AppLockDeps = {
    enabled: () => Promise.resolve(enabled),
    authenticate: () => Promise.resolve(passes),
    clearCache: () => cleared.push(now),
    now: () => now,
  };
  return { lock: createAppLock(deps), cleared, tick: (ms: number) => (now += ms) };
}

describe('app lock (T-911 R10)', () => {
  it('is off by default: a cold start never locks', async () => {
    const r = rig(false);
    await r.lock.start();
    expect(r.lock.isLocked()).toBe(false);
  });

  it('locks a cold start when on, and the lock clears the query cache', async () => {
    const r = rig(true);
    const seen: boolean[] = [];
    r.lock.subscribe((l) => seen.push(l));
    await r.lock.start();
    expect(r.lock.isLocked()).toBe(true);
    expect(r.cleared).toHaveLength(1);
    expect(seen).toEqual([true]);
  });

  it('locks after 5 minutes in the background, not before', async () => {
    const r = rig(true);
    r.lock.onBackground();
    r.tick(LOCK_AFTER_MS - 1);
    await r.lock.onForeground();
    expect(r.lock.isLocked()).toBe(false);
    r.lock.onBackground();
    r.tick(LOCK_AFTER_MS);
    await r.lock.onForeground();
    expect(r.lock.isLocked()).toBe(true);
    expect(r.cleared).toHaveLength(1);
  });

  it('counts from the first background event, not a later inactive one', async () => {
    const r = rig(true);
    r.lock.onBackground();
    r.tick(LOCK_AFTER_MS - 10);
    r.lock.onBackground();
    r.tick(10);
    await r.lock.onForeground();
    expect(r.lock.isLocked()).toBe(true);
  });

  it('unlocks only when the system prompt passes', async () => {
    const fail = rig(true, false);
    await fail.lock.start();
    expect(await fail.lock.unlock()).toBe(false);
    expect(fail.lock.isLocked()).toBe(true);
    const pass = rig(true, true);
    await pass.lock.start();
    expect(await pass.lock.unlock()).toBe(true);
    expect(pass.lock.isLocked()).toBe(false);
  });

  it('stays locked when the prompt throws', async () => {
    const lock = createAppLock({
      enabled: () => Promise.resolve(true),
      authenticate: () => Promise.reject(new Error('cancelled')),
      clearCache: () => {},
      now: () => 0,
    });
    await lock.start();
    expect(await lock.unlock()).toBe(false);
    expect(lock.isLocked()).toBe(true);
  });
});
