import { describe, expect, it } from 'vitest';
import { retryDeadlock } from './deadlock.js';

const failure = (code: string) => new Error('Failed query', { cause: { code } });

describe('T-824 the crawl after a deadlock', () => {
  it('runs the transaction again until it goes through', async () => {
    let runs = 0;
    const result = await retryDeadlock(() => {
      runs += 1;
      return runs < 3 ? Promise.reject(failure('40P01')) : Promise.resolve('stored');
    });
    expect({ result, runs }).toEqual({ result: 'stored', runs: 3 });
  });

  it('gives up after five retries, and at once on any other error', async () => {
    for (const [code, expected] of [
      ['40P01', 6],
      ['08006', 1],
    ] as const) {
      let runs = 0;
      const err = failure(code);
      await expect(
        retryDeadlock(() => {
          runs += 1;
          return Promise.reject(err);
        }),
      ).rejects.toBe(err);
      expect(runs).toBe(expected);
    }
  });
});
