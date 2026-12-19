import { describe, expect, it } from 'vitest';
import { parseAnswerRef } from './fill-session.js';

const ID = '0b6c0d9e-1f6a-4a52-9a77-6c3f0f0f0f0f';

describe('parseAnswerRef (T-408)', () => {
  it.each([
    [`answer:${ID}`, { kind: 'answer', id: ID }],
    [`override:${ID.toUpperCase()}`, { kind: 'override', id: ID }],
    [`file:${ID}`, { kind: 'file', id: ID }],
    ['account:email', { kind: 'account', field: 'email' }],
    ['account:phone', { kind: 'account', field: 'phone' }],
  ])('%s', (ref, want) => {
    expect(parseAnswerRef(ref)).toEqual(want);
  });

  it.each([
    'answer:not-a-uuid',
    'account:workos_user_id',
    'account:wrapped_dek',
    `pack:${ID}`,
    `users:${ID}`,
    'answer',
    '',
    `answer:${ID}; DROP TABLE answers`,
  ])('refuses %j', (ref) => {
    expect(parseAnswerRef(ref)).toBeNull();
  });
});
