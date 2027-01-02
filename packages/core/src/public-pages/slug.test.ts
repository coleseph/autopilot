import { describe, expect, it } from 'vitest';
import { publicSlug } from './slug.js';

describe('public page slug (T-964 D11)', () => {
  it('T-964 D11: keeps only ascii letters, digits and hyphens, at most 80 characters', () => {
    expect(publicSlug('Senior Backend Engineer (Payments) – Austin, TX')).toBe(
      'senior-backend-engineer-payments-austin-tx',
    );
    expect(publicSlug('Café  Manager')).toBe('cafe-manager');
    expect(publicSlug('<script>alert(1)</script>')).toBe('script-alert-1-script');
    const long = publicSlug('a'.repeat(200));
    expect(long).toHaveLength(80);
    expect(publicSlug('x'.repeat(79) + ' y')).toBe('x'.repeat(79));
  });

  it('T-964 D11: text with nothing usable gets a fixed word, never an empty slug', () => {
    expect(publicSlug('日本語')).toBe('job');
    expect(publicSlug('')).toBe('job');
  });
});
