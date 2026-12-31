import { describe, expect, it } from 'vitest';
import { unconfiguredGmail } from './unconfigured.js';

/** Every method of the service that can start or finish a Google consent. */
const CONSENT_STARTS = [
  'startConnect',
  'startMobileConnect',
  'beginFlow',
  'stashCallback',
  'completeConnect',
  'completeMobileConnect',
] as const;

describe('Gmail switched off (T-1018)', () => {
  it('T-1018 AC 2: no route starts a Google consent and the status says it is not offered', async () => {
    expect((await unconfiguredGmail.status('u')).offered).toBe(false);
    for (const name of CONSENT_STARTS) {
      const service = unconfiguredGmail as unknown as Record<
        string,
        (...a: unknown[]) => Promise<unknown>
      >;
      await expect(service[name]?.('u', 'x', 'y')).rejects.toMatchObject({ code: 'unavailable' });
    }
  });
  it('T-1018 AC 2: the list covers every method that takes part in consent', () => {
    const rest = Object.keys(unconfiguredGmail).filter(
      (k) => !(CONSENT_STARTS as readonly string[]).includes(k),
    );
    expect(rest.sort()).toEqual(
      [
        'activity',
        'cancelMobileConnect',
        'disconnect',
        'handlePush',
        'requestUndo',
        'setMode',
        'status',
      ].sort(),
    );
  });
});
