// Fake answers for the onboarding routes (T-905). Each section keeps its own, and `index.ts` collects them.
const VIEW = {
  steps: [
    { id: 'titles', label: 'Titles', skippable: false, status: 'current' },
    { id: 'profile', label: 'Profile', skippable: false, status: 'upcoming' },
  ],
  currentStep: 'titles',
  complete: false,
};

export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/onboarding$/u, VIEW],
  [/^POST \/v1\/onboarding\/steps\/[^/]+$/u, VIEW],
];
