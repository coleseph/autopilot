import { describe, expect, it } from 'vitest';
import { isAccountPlusAddress } from './contact-email.js';

describe('isAccountPlusAddress', () => {
  const acct = 'cole@example.com';
  it('accepts a plus-address of the account email', () => {
    expect(isAccountPlusAddress(acct, 'cole+backend@example.com')).toBe(true);
    expect(isAccountPlusAddress(acct, 'COLE+Backend@Example.com'.toLowerCase())).toBe(true);
  });
  it('rejects other addresses, other domains, no tag, multiple tags, bad tags', () => {
    for (const bad of [
      'someone@example.com',
      'cole@example.com',
      'cole+x@other.com',
      'cole+a+b@example.com',
      'cole+@example.com',
      'cole+has space@example.com',
      'cole+UPPER_@example.com',
      `cole+${'a'.repeat(33)}@example.com`,
      'colee+x@example.com',
      'not-an-email',
    ])
      expect(isAccountPlusAddress(acct, bad)).toBe(false);
  });
  it('the account email may itself carry the default +jobs tag', () => {
    expect(isAccountPlusAddress('cole+jobs@example.com', 'cole+backend@example.com')).toBe(true);
  });
});
