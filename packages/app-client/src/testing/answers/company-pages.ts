// Fake answers for the company page routes (T-951). Each section keeps its own, and `index.ts` collects them.
const REQUEST = {
  id: '018f0000-0000-7000-8000-0000000000a1',
  company: 'Acme',
  url: 'https://acme.example/careers',
  state: 'pending',
  reason: null,
  createdAt: '2026-12-26T00:00:00.000Z',
  decidedAt: null,
};
export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/company-pages$/u, { requests: [REQUEST] }],
  [/^POST \/v1\/company-pages$/u, REQUEST],
];
