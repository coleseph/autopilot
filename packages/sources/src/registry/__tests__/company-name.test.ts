/** T-894 D1 / AC 1: the company name comes from the board, cleaned once. */
import { describe, expect, it } from 'vitest';
import { boardCompanyName } from '../company-name.js';

describe('T-894 AC 1: boardCompanyName', () => {
  it.each([
    [{ slug: 'acme-robotics' }, 'acme-robotics'],
    [{ slug: 'Acme_Robotics' }, 'Acme_Robotics'],
    [{ stated: 'Acme Robotics', slug: 'acme-robotics' }, 'Acme Robotics'],
    [{ stated: '  Acme \n\t Robotics  ', slug: 'x' }, 'Acme Robotics'],
    [{ stated: 'Acme\u202Egnitset', slug: 'x' }, 'Acme gnitset'],
    [{ stated: '\u200B\u0007', slug: 'fallback' }, 'fallback'],
    [{ stated: '', slug: 'careers.example.com' }, 'careers.example.com'],
    [{ stated: '\uFF21cme', slug: 'x' }, 'Acme'],
    [{ stated: null, slug: 'slug-only' }, 'slug-only'],
  ])('%j gives %j', (board, name) => {
    expect(boardCompanyName(board)).toBe(name);
  });

  it('cuts a very long name at 200 characters', () => {
    expect(boardCompanyName({ stated: 'a'.repeat(500), slug: 'x' })).toHaveLength(200);
  });
});
