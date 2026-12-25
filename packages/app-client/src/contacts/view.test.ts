import { describe, expect, it } from 'vitest';
import { ADD_NOTICE, failureText } from './view.js';

describe('contacts wording', () => {
  it('has a notice for every add result and a closed failure text', () => {
    for (const k of ['added', 'duplicate', 'cap', 'suppressed', 'marked'])
      expect(ADD_NOTICE[k]).toBeTruthy();
    expect(failureText('not_found')).toBe('That contact was not found.');
    expect(failureText('anything else')).toBe(
      'Contacts are unavailable right now. Nothing was changed.',
    );
  });
});
