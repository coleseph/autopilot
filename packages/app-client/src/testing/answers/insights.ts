// Fake answers for the Insights routes (T-905). Each section keeps its own, and `index.ts` collects them.
import { ID } from './shared.js';

export const fakeAnswers: readonly [RegExp, unknown][] = [
  [
    /^GET \/v1\/insights$/u,
    { minSample: 5, totals: { submitted: 0, resolved: 0, positive: 0, pending: 0 }, items: [] },
  ],
  [/^POST \/v1\/insights\/[^/]+\/(accept|dismiss)$/u, { id: ID, status: 'applied' }],
];
