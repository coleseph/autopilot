import { describe, expect, it } from 'vitest';
import { linkDecision, RETURN_POLL_SECONDS, type Storefront } from './view.js';

describe('linkDecision (T-933 section 2)', () => {
  const storefronts: Storefront[] = ['US', 'other', 'unknown'];
  const platforms = ['ios', 'android'] as const;

  it.each(
    storefronts.flatMap((storefront) =>
      [false, true].flatMap((linksOff) =>
        platforms.map((platform) => ({ storefront, linksOff, platform })),
      ),
    ),
  )('storefront $storefront, switch off $linksOff, $platform', (input) => {
    const d = linkDecision(input);
    // Links show only on a US storefront while the switch is not on.
    expect(d.allowed).toBe(input.storefront === 'US' && !input.linksOff);
    expect(d.why).toBe(input.linksOff ? 'switch' : input.storefront === 'US' ? 'ok' : 'storefront');
  });

  it('polls at 2, 4, 8, 16 and 30 s, then every 30 s until 2 minutes', () => {
    expect([...RETURN_POLL_SECONDS]).toEqual([2, 4, 8, 16, 30, 60, 90, 120]);
  });
});
