// Fake answers for the Needs-you routes (T-905). Each section keeps its own, and `index.ts` collects them.
export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/needs-you$/u, { items: [], nextCursor: null }],
  [/^POST \/v1\/needs-you\/[^/]+\/resolve$/u, { outcome: 'none' }],
];
