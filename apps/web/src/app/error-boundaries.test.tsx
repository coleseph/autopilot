import type * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const reportClientError = vi.fn();
vi.mock('react', async (orig) => ({
  ...(await orig<typeof React>()),
  useEffect: (fn: () => void) => {
    fn();
  },
}));
vi.mock('@autopilot/ui', () => ({ ErrorState: () => null }));
vi.mock('@autopilot/ui/styles.css', () => ({}));
vi.mock('../lib/report-client-error.js', () => ({ reportClientError }));

beforeEach(() => {
  reportClientError.mockClear();
});

describe('error screens report to the beacon (T-817)', () => {
  const error = Object.assign(new RangeError('private text'), { digest: 'd-9' });
  const reset = vi.fn();

  it.each(['./error.js', './(app)/error.js', './global-error.js'])(
    '%s reports once',
    async (file) => {
      const mod = (await import(/* @vite-ignore */ file)) as {
        default: (p: { error: typeof error; reset: () => void }) => unknown;
      };
      mod.default({ error, reset });
      expect(reportClientError).toHaveBeenCalledTimes(1);
      expect(reportClientError).toHaveBeenCalledWith(error);
    },
  );
});
