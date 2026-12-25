// Fake answers for the Privacy routes (T-905). Each section keeps its own, and `index.ts` collects them.
import { ID } from './shared.js';

const DELETION = {
  status: 'scheduled',
  requestedAt: '2026-12-19T00:00:00.000Z',
  scheduledFor: '2026-12-26T00:00:00.000Z',
};
const EXPORT = {
  exportId: ID,
  status: 'ready',
  requestedAt: '2026-12-19T00:00:00.000Z',
  expiresAt: '2026-12-22T00:00:00.000Z',
};
export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/privacy\/deletion$/u, DELETION],
  [/^GET \/v1\/privacy\/exports\/latest$/u, { export: EXPORT }],
  [/^POST \/v1\/privacy\/exports$/u, EXPORT],
  [
    /^POST \/v1\/privacy\/exports\/[^/]+\/download$/u,
    { url: 'https://bucket.s3.amazonaws.com/x', expiresAt: '2026-12-19T00:10:00.000Z' },
  ],
  [/^POST \/v1\/privacy\/deletion$/u, DELETION],
  [/^DELETE \/v1\/privacy\/deletion$/u, { ...DELETION, status: 'cancelled', scheduledFor: null }],
];
