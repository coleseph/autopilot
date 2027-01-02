// Fake answers for the Jobs routes (T-905). Each section keeps its own, and `index.ts` collects them.
import { ID, WINDOW } from './shared.js';

export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/profiles$/u, { items: [] }],
  [
    /^GET \/v1\/profiles\/[^/]+\/queue$/u,
    { items: [], remaining: WINDOW, held: [{ matchId: ID, reason: 'below_threshold' }] },
  ],
  [
    /^POST \/v1\/queue\/[^/]+\/accept$/u,
    { applicationId: ID, lane: 'one_tap', created: true, remaining: WINDOW },
  ],
  [/^POST \/v1\/queue\/[^/]+\/skip$/u, { matchId: ID, skipped: true }],
  [/^POST \/v1\/jobs\/[^/]+\/report$/u, { jobId: ID, reported: true, created: true }],
  [/^GET \/v1\/profiles\/[^/]+\/queue\/shelf$/u, { items: [] }],
  [/^POST \/v1\/queue\/[^/]+\/save$/u, { matchId: ID, saved: true }],
  [/^POST \/v1\/queue\/[^/]+\/unskip$/u, { matchId: ID, restored: true }],
  [/^GET \/v1\/roles\/marked\/saved$/u, { roleIds: [ID] }],
  [
    /^POST \/v1\/profiles\/[^/]+\/roles\/[^/]+\/apply$/u,
    { applicationId: ID, lane: 'one_tap', created: true, remaining: WINDOW },
  ],
];
