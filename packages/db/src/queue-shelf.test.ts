import { describe, expect, it } from 'vitest';
import { placesLine } from './queue-shelf.js';

describe('placesLine (T-830)', () => {
  it('leaves a card with up to three places as it is, and one place too', () => {
    expect(placesLine(null)).toBeNull();
    expect(placesLine('Austin, TX')).toBe('Austin, TX');
    expect(placesLine('Austin, TX; New York, NY; Denver, CO')).toBe(
      'Austin, TX; New York, NY; Denver, CO',
    );
  });
  it('shortens a posting of twenty places to three and how many more', () => {
    const twenty = Array.from({ length: 20 }, (_, i) => `City ${String(i)}, TX`).join('; ');
    expect(placesLine(twenty)).toBe('City 0, TX; City 1, TX; City 2, TX and 17 more');
  });
});
