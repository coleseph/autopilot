import { describe, expect, it } from 'vitest';
import { FileNotCleanError, SCAN_DEADLINE_MS, waitForCleanFile } from './file-scan.js';

const FILE = '018f0000-0000-7000-8000-0000000000f1';

/** A fake API whose `files.get` answers the given statuses in order, then repeats the last. */
function api(statuses: string[]) {
  const polls: number[] = [];
  let i = 0;
  const fetchFn = ((url: string | URL | Request) => {
    const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    expect(u).toContain(`/v1/files/${FILE}`);
    const status = statuses[Math.min(i, statuses.length - 1)];
    i += 1;
    polls.push(i);
    return Promise.resolve(
      new Response(JSON.stringify({ fileId: FILE, status, purpose: 'resume', sizeBytes: 3 }), {
        headers: { 'content-type': 'application/json' },
      }),
    );
  }) as typeof fetch;
  return { polls, opts: { baseUrl: 'https://api.test', fetch: fetchFn } as never };
}

function clock() {
  let t = 0;
  const sleeps: number[] = [];
  return {
    sleeps,
    sleep: (ms: number) => {
      sleeps.push(ms);
      t += ms;
      return Promise.resolve();
    },
    now: () => t,
  };
}

describe('waitForCleanFile (T-716)', () => {
  it('returns once the file is clean, backing off 250 ms doubling to 2 s', async () => {
    const a = api(['pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'clean']);
    const c = clock();
    await waitForCleanFile(a.opts, FILE, c);
    expect(c.sleeps).toEqual([250, 500, 1000, 2000, 2000, 2000]);
    expect(a.polls).toHaveLength(7);
  });

  it('throws for a quarantined file and never reports it clean', async () => {
    const a = api(['pending', 'quarantined']);
    await expect(waitForCleanFile(a.opts, FILE, clock())).rejects.toMatchObject({
      reason: 'quarantined',
    });
  });

  it('gives up after 90 s with "still checking"', async () => {
    const a = api(['pending']);
    const c = clock();
    const err = await waitForCleanFile(a.opts, FILE, c).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FileNotCleanError);
    expect(err).toMatchObject({ reason: 'timeout' });
    expect(c.now()).toBeLessThanOrEqual(SCAN_DEADLINE_MS);
  });
});
