// Fake answers for the visibility routes (T-975). Each section keeps its own, and `index.ts` collects them.
const VIEW = {
  status: 'active',
  chosenFacts: {
    skills: true,
    region: false,
    workModes: false,
    relocationOk: false,
    activeThisMonth: false,
  },
  optedInAt: '2026-12-31T00:00:00.000Z',
  expiresAt: '2027-03-01T00:00:00.000Z',
  card: null,
  heldReason: 'too_few_in_group',
  blocks: [
    { companyId: '018f0000-0000-7000-8000-0000000000a2', name: 'Acme', source: 'current_job' },
  ],
};
export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/visibility$/u, VIEW],
  [/^PUT \/v1\/visibility$/u, VIEW],
  [/^POST \/v1\/visibility\/(renew|withdraw)$/u, VIEW],
  [
    /^GET \/v1\/visibility\/block-suggestions$/u,
    {
      matches: [
        { companyId: '018f0000-0000-7000-8000-0000000000a2', name: 'Acme', source: 'current_job' },
      ],
      unmatched: ['TinyCo'],
    },
  ],
];
