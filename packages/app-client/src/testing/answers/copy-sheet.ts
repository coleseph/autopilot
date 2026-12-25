// Fake answers for the copy sheet routes (T-905). Each section keeps its own, and `index.ts` collects them.
import { ID } from './shared.js';

export const fakeAnswers: readonly [RegExp, unknown][] = [
  [
    /^GET \/v1\/applications\/[^/]+\/copy-sheet$/u,
    {
      applicationId: ID,
      title: 'Engineer',
      company: 'Acme',
      postingUrl: 'https://jobs.example.test/1',
      rows: [
        { kind: 'text', fieldId: ID, label: 'Email', value: 'a@example.test' },
        { kind: 'hidden', fieldId: ID, label: 'Gender', intentKey: 'eeo_gender' },
        { kind: 'needs_you', fieldId: ID, label: 'Why us?' },
      ],
    },
  ],
  [/^GET \/v1\/applications\/[^/]+\/copy-sheet\/[^/]+$/u, { fieldId: ID, value: 'secret' }],
];
