// Fake answers for the Support access routes (T-905). Each section keeps its own, and `index.ts` collects them.
import { ID } from './shared.js';

const GRANT = {
  id: ID,
  scopes: ['account'],
  ticketRef: null,
  createdAt: '2026-12-19T00:00:00.000Z',
  expiresAt: '2026-12-20T00:00:00.000Z',
  revokedAt: null,
};

export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/support\/grants$/u, { items: [GRANT] }],
  [/^GET \/v1\/support\/activity$/u, { items: [], nextBefore: '2026-12-01T00:00:00.000Z' }],
  [/^POST \/v1\/support\/grants$/u, GRANT],
  [/^DELETE \/v1\/support\/grants\/[^/]+$/u, { ...GRANT, revokedAt: '2026-12-19T01:00:00.000Z' }],
  [/^POST \/v1\/auth\/step-up\/challenge$/u, { challengeId: 'c1' }],
];
