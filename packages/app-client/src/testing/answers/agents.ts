// Fake answers for the Agents routes (T-905). Each section keeps its own, and `index.ts` collects them.
import { ID } from './shared.js';

export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/agents\/actions$/u, { items: [], nextCursor: null }],
  [/^POST \/v1\/agents\/actions\/[^/]+\/approve$/u, { id: ID, status: 'approved' }],
  [/^POST \/v1\/agents\/actions\/[^/]+\/reject$/u, { id: ID, status: 'rejected' }],
  [
    /^POST \/v1\/agents\/actions\/[^/]+\/execute$/u,
    { id: ID, handoff: { channel: 'copy', text: 'hello' } },
  ],
];
