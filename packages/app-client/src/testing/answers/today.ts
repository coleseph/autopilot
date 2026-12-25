// Fake answers for the application list Today reads (T-905). The applications section brings its own
// answers for the other application routes; this one covers only the list.
export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/applications$/u, { items: [], nextCursor: null, total: 0 }],
];
