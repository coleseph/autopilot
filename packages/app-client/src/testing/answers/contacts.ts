// Fake answers for the Contacts routes (T-905). Each section keeps its own, and `index.ts` collects them.
export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/contacts$/u, { items: [], nextCursor: null }],
  [/^POST \/v1\/contacts$/u, { result: 'added' }],
  [/^POST \/v1\/contacts\/suppress$/u, { ok: true }],
];
