// Fake answers for the Practice routes (T-905). Each section keeps its own, and `index.ts` collects them.
import { ID } from './shared.js';

const SESSION = {
  id: ID,
  mode: 'voice',
  status: 'transcribing',
  failure: null,
  questionKey: 'common:q1',
  questionText: 'Q',
  transcript: null,
  score: null,
  createdAt: '2026-12-19T00:00:00.000Z',
};
const VOICE = { available: true, consented: true, secondsLeft: 60, maxAnswerSeconds: 180 };

// Practice (T-905) and the file routes its voice answers use.
export const fakeAnswers: readonly [RegExp, unknown][] = [
  [
    /^GET \/v1\/practice\/queue$/u,
    { items: [{ questionKey: 'common:q1', questionText: 'Q', reason: 'common', box: null }] },
  ],
  [/^POST \/v1\/practice\/sessions$/u, SESSION],
  [/^GET \/v1\/practice\/sessions\/[^/]+$/u, SESSION],
  [/^POST \/v1\/practice\/sessions\/[^/]+\/answer$/u, SESSION],
  [/^DELETE \/v1\/practice\/sessions\/[^/]+$/u, { ok: true }],
  [/^GET \/v1\/practice\/voice$/u, VOICE],
  [/^PUT \/v1\/practice\/voice\/consent$/u, VOICE],
  [
    /^POST \/v1\/files\/uploads$/u,
    {
      fileId: ID,
      uploadUrl: 'https://store.test/put',
      uploadHeaders: { 'x-amz-tagging': 'retention=24h' },
      expiresInSeconds: 300,
    },
  ],
  [/^POST \/v1\/files\/[^/]+\/complete$/u, { fileId: ID, status: 'pending' }],
  [/^GET \/v1\/files\/[^/]+$/u, { fileId: ID, status: 'clean', purpose: 'audio', sizeBytes: 3 }],
];
